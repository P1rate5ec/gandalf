import {
	CardScreen,
	FactLedger,
	SentenceSplitter,
} from "../domain/safety/index.js";
import type { CallEndReason } from "../domain/shared/enums.js";
import { recordAudit } from "../services/audit.js";
import { callerIdOrNull } from "../services/caller_id.js";
import { appendTurn } from "../services/calls.js";
import type { CardWithdrawal } from "../services/card_withdrawal.js";
import type { ServiceDeps } from "../services/deps.js";
import { refreshExpiry } from "../services/pending_actions.js";
import type { CallContext, ToolContext } from "../tools/registry.js";
import { FallbackConversation } from "./fallback_mode.js";
import { History } from "./history.js";
import { TurnTimer } from "./metrics.js";
import type { NotAnInquiry } from "./not_an_inquiry.js";
import { matchWordPrefix } from "./spoken_prefix.js";
import type {
	CallAction,
	CallSessionDeps,
	CallSessionParams,
	OutputEvent,
	TurnMetrics,
} from "./types.js";

/** normal: the model talks; fallback: no model, database still used; spool: no model, no database. */
export type SessionMode = "normal" | "fallback" | "spool";

export interface TranscriptEntry {
	role: "caller" | "assistant";
	text: string;
	turn_id?: string;
	/**
	 * Round 4 (FR-1): the turn's stored identity, from the id port when the turn is created: the
	 * live write stores the row with it and a spool record carries it, so replay finds the row.
	 */
	row_id: string;
}

/** One assistant turn being produced. */
export class TurnState {
	readonly texts: string[] = [];
	readonly actions: CallAction[] = [];
	/** SAFE_REPLACEMENT_LINE spoken in this turn (at most once). */
	replaced = false;
	readonly timer: TurnTimer;
	/** Task 9: ids of the actions proposed in this turn (never decided by clock times). */
	readonly proposed: string[] = [];
	/**
	 * Task 9: set by emitPrompt after a prompt's last sentence, cleared by any later emit.
	 * `content_end` is the number of words emitted in the turn up to the end of the read-back
	 * content (the word rule of matchWordPrefix). Task 13: `source` is set only for a code
	 * prompt (repetition, re-ask or keypad prompt); a tool's prompt leaves it unset.
	 */
	promptFor:
		| { action_id: string; content_end: number; source?: "code" }
		| undefined;
	/**
	 * SA-4: the model was asked in this turn after code had handled the input (the request did
	 * not end with the caller's own words).
	 */
	modelAfterCode = false;
	/** The prompt the turn before this one ended on, if it did. */
	promptAtStart: { turn_id: string; action_id: string } | undefined;
	/** This turn answers a read-back cut off by a listening sound (confirmation_flow.ts). */
	backchannelFor: string | undefined;
	/** Task 9: the action whose reply was awaited when this turn began (Task 10 reads it). */
	awaitingAtStart: string | undefined;
	/** The fill-in line said in this turn (acknowledge.ts): words, but no answer. */
	acknowledgement: string | undefined;
	/** What tools' own words said in this turn (said_again.ts). */
	readonly toolSentences = new Set<string>();
	/** BR-1: sentences the transport has taken; what a cut turn is cut back to. */
	delivered = 0;
	/** BR-1: the cut was settled (cut_turn.ts). */
	settledCut = false;
	/**
	 * P6b-1 fix round 1: settling the cut dropped a transfer action the carrier never got; its
	 * `transfer_withdrawn` row is still to be written (cut_turn.ts).
	 */
	transferWithdrawn = false;
	/** P6b-1c: the request rows (`transfer_requested`) whose transfer this cut turn withdrew. */
	readonly withdrawnRequests: number[] = [];
	/** BR-1: what a hang-up or transfer decided in this turn is undone to when it is cut. */
	before: {
		hungUp: boolean;
		awaitingTransfer: boolean;
		endReasonOverride: CallEndReason | undefined;
	} = { hungUp: false, awaitingTransfer: false, endReasonOverride: undefined };

	constructor(
		readonly id: string,
		now: () => number,
		readonly signal?: AbortSignal,
	) {
		this.timer = new TurnTimer(now);
	}

	/** Something was said in this turn besides the fill-in line. */
	get saidSomething(): boolean {
		return this.texts.length > (this.acknowledgement === undefined ? 0 : 1);
	}

	/** BR-1: the caller cut in, or the transport went away: nothing more is said in this turn. */
	get interrupted(): boolean {
		return this.signal?.aborted === true;
	}
}

/** An open read-back as the session knows it. */
export interface HeldReadBack {
	readonly tool: string;
	readonly read_back: string;
	readonly payload: unknown;
}

/** Mutable per-call state shared by the session's collaborators. One per call; no I/O of its own beyond helpers. */
export class SessionCore {
	callId = "";
	startedAtMs = 0;
	mode: SessionMode = "normal";
	readonly history = new History();
	readonly ledger = new FactLedger();
	readonly fallback: FallbackConversation;
	latestCallerSeq = 0;
	callerInputs = 0;
	silenceCount = 0;
	substantiveSpeech = false;
	greeted = false;
	disclosureSpoken = false;
	/** The database failed outside a turn (noteSpoken); the next turn enters spool mode. */
	pendingSpool = false;
	/** BR-1: the last turn was cut before a word of it was sent; nothing has answered since. */
	unanswered = false;
	emergencyDelivered = false;
	/** L-16: the caller certainly used or asked for another language (other_language.ts). */
	otherLanguage = false;
	/** L-16: the keypad was offered for a callback number, and whether one was keyed in. */
	otherLanguageNumberAsked = false;
	otherLanguageNumberTaken = false;
	/** Fill-in lines said in this call, and the last one (acknowledge.ts). */
	acknowledgements = 0;
	lastAcknowledgement: string | undefined;
	/** L-18: the model ended the call as a wrong number or spam (not_an_inquiry.ts checks it). */
	endedAs: NotAnInquiry | undefined;
	isUrgent = false;
	callerAskedForHuman = false;
	awaitingTransfer = false;
	/**
	 * P6b-1c: the `transfer_requested` rows of transfers decided in the running turn (cleared
	 * when a turn begins). A cut turn withdraws them (cut_turn.ts).
	 */
	readonly decidedTransfers: number[] = [];
	/**
	 * P6b-1c: request rows whose transfer this session withdrew (its turn was cut before the
	 * carrier got it). Known here even when the `transfer_withdrawn` row could not be written,
	 * so this session's transfer guard does not count them as under way (services/transfers.ts).
	 */
	readonly withdrawnTransfers = new Set<number>();
	hungUp = false;
	endReasonOverride: CallEndReason | undefined;
	llmFailureKind: string | undefined;
	spoolWritten = false;
	/** Task 13c (OP-9): a spool write was started for this call (it may have failed or be in flight). */
	spoolAttempted = false;
	/** Task 13c (OP-8): the transport ended the call (end() was called). */
	ended = false;
	/** Task 13c round 2 (OR-1): spool records built for this call (each carries its number). */
	spoolAttempts = 0;
	/** HR-4: a captured callback number was withdrawn as card digits (spool records say so). */
	phoneWithdrawn = false;
	/** Task 15 (OR-4): the latest spool write failed; the capture is in memory only. */
	spoolUnwritten = false;
	/** ER-6: a capture retry's database import still running (finalize.ts). */
	captureImport: Promise<void> | undefined;
	/** Task 13c round 2 (OR-2): turns whose read-back digits were masked (reports keep them masked). */
	readonly maskedTurns = new Set<string>();
	/** Task 13b Part C: the one spool_id every spool attempt for this call carries. */
	spoolId: string | undefined;
	/** Set when spool mode was entered for a reason other than an outage; writeSpoolOnce prefers it. */
	spoolReason: string | undefined;
	/** The fallback machine's capture was saved through services. */
	fallbackSaved = false;
	readonly transcript: TranscriptEntry[] = [];
	readonly metrics: TurnMetrics[] = [];
	readonly turnRows = new Map<string, string>();
	/** K-07: the text emitted to the transport per turn (say lines joined by one space), "" included. */
	readonly emittedTurns = new Map<string, string>();
	/** K-07: emitted words covered by the last accepted report of each turn. */
	readonly reportedWords = new Map<string, number>();
	readonly productRequestIds = new Set<string>();
	/**
	 * H-1: the caller ID as normalised (valid E.164 or null). Replaced by the stored
	 * call row's value once the call has started; the raw transport value is never used.
	 */
	callerId: string | null;
	/** R-17 extended (T-10): model requests and tool executions made in this call. */
	modelCalls = 0;
	/** Failed model turns in a row (model_failures_tolerated). */
	modelFailures = 0;
	toolCalls = 0;
	/**
	 * Digits from caller inputs across this call, so a card split over more than two
	 * turns, a keypad entry, or a glued digit word is redacted before a provider sees it.
	 */
	readonly cardScreen = new CardScreen();
	/** Per open read-back, what it holds (card_withdrawal.ts finds a card's digits in it). */
	readonly proposals = new Map<string, HeldReadBack>();
	/** S-1: the fallback's number was withdrawn before it was confirmed (a task may say so). */
	numberNotKept = false;
	/** A payment card was completed on this call. */
	cardCompleted = false;
	/** Read-backs withdrawn as a card's: a spool record names them, for the import. */
	readonly withdrawnActions = new Set<string>();
	/** Withdrawals whose storage half has not been written. */
	readonly owedWithdrawals: CardWithdrawal[] = [];
	/** Task 9: the last persisted turn's prompt, if that turn ended on one. */
	promptTurn:
		| {
				turn_id: string;
				action_id: string;
				content_end: number;
				source?: "code";
		  }
		| undefined;
	/**
	 * Task 9: the action whose read-back the transport reported as played to the end of its
	 * content, in the latest turn. Any new turn ends the wait (beginTurn).
	 */
	awaitingReplyFor: string | undefined;
	/** The tool of the awaited action, for the audit when a shorter report clears the wait. */
	awaitedToolName: string | undefined;
	/**
	 * Task 15 (EC-6): a wait a shorter report cleared in memory while its writes failed; the
	 * report's retry still writes `reply_wait_cleared` for it (once).
	 */
	owedWaitClear:
		| { action_id: string; tool_name: string | undefined }
		| undefined;
	/** Task 9 (R2-W2-C12): the action ids each turn's accepted reports marked as heard. */
	readonly markedByTurn = new Map<string, string[]>();
	/** Task 10: replies to each action's read-back the reply check kept (unclear or failed). */
	readonly unclearReplies = new Map<string, number>();
	/** Per action, read-backs said again because a listening sound cut them off. */
	readonly backchannels = new Map<string, number>();
	/**
	 * Task 11 (round-3 note 2, ruling H): the action whose keypad prompt was spoken because the
	 * model-call cap was reached. Read and cleared at the start of the next input.
	 */
	capKeypadPromptFor: string | undefined;
	/**
	 * Task 13 (R2-W2-C1): per action, the code prompts in a row the transport did not report
	 * heard to the end of their content; a heard prompt resets it (beginTurn).
	 */
	readonly unheardPrompts = new Map<string, number>();
	private turnCounter = 0;

	constructor(
		readonly deps: CallSessionDeps,
		readonly params: CallSessionParams,
	) {
		this.callerId = callerIdOrNull(params.from_e164);
		this.fallback = new FallbackConversation({
			caller_id: this.callerId,
			default_country: deps.services.config.locale.default_country ?? null,
		});
	}

	get isText(): boolean {
		return this.params.channel === "text";
	}

	get services(): ServiceDeps {
		return this.deps.services;
	}

	/** A new turn ends any wait: the awaited action moves into the turn's awaitingAtStart. */
	beginTurn(signal?: AbortSignal): TurnState {
		this.turnCounter++;
		this.decidedTransfers.length = 0;
		const turn = new TurnState(
			`turn-${this.turnCounter}`,
			this.deps.monotonic_ms,
			signal,
		);
		turn.awaitingAtStart = this.awaitingReplyFor;
		turn.before = {
			hungUp: this.hungUp,
			awaitingTransfer: this.awaitingTransfer,
			endReasonOverride: this.endReasonOverride,
		};
		// Task 13 (addition A): read the last turn's prompt before it is cleared below.
		const prompt = this.promptTurn;
		turn.promptAtStart = prompt;
		if (prompt !== undefined) {
			const id = prompt.action_id;
			if (this.awaitingReplyFor === id) this.unheardPrompts.set(id, 0);
			else if (prompt.source === "code")
				this.unheardPrompts.set(id, (this.unheardPrompts.get(id) ?? 0) + 1);
		}
		this.awaitingReplyFor = undefined;
		this.awaitedToolName = undefined;
		// A report arriving while this turn runs cannot make the earlier prompt awaited again.
		this.promptTurn = undefined;
		return turn;
	}

	/** One sentence out to the transport. Every caller of this either guarded the text or built it in code. */
	emit(turn: TurnState, text: string): OutputEvent {
		turn.promptFor = undefined;
		turn.texts.push(text);
		turn.timer.sentenceEmitted();
		return { type: "say", turn_id: turn.id, text };
	}

	/** Code-built lines: emitted and recorded in the model's history as spoken. */
	speakCode(turn: TurnState, lines: readonly string[]): OutputEvent[] {
		const events = lines.map((line) => this.emit(turn, line));
		if (this.mode === "normal" && lines.length > 0)
			this.history.addAssistant(turn.id, lines.join(" "));
		return events;
	}

	/**
	 * R2-W2-A2: a prompt (read-back content plus its wrapper) said sentence by sentence; then
	 * the turn records where the content ends. A tool's prompt reaches history only as the
	 * tool's spoken segment; a code-built prompt adds one assistant entry, as speakCode does.
	 * Task 11 (R2-W2-C2, round-3 note 3, ruling I): a code prompt first refreshes its action's
	 * expiry; outside normal mode, or when the refresh fails (lapsed, resolved, not this
	 * call's), it is not spoken at all. Returns whether the prompt was spoken.
	 */
	async *emitPrompt(
		turn: TurnState,
		prompt: {
			action_id: string;
			content: string;
			text: string;
			source: "tool" | "code";
		},
	): AsyncGenerator<OutputEvent, boolean> {
		if (
			prompt.source === "code" &&
			(this.mode !== "normal" ||
				!(await refreshExpiry(this.services, this.callId, prompt.action_id)))
		)
			return false;
		const before = wordCount(turn.texts.join(" "));
		const splitter = new SentenceSplitter();
		for (const sentence of [...splitter.push(prompt.text), ...splitter.flush()])
			yield this.emit(turn, sentence);
		if (prompt.source === "code" && this.mode === "normal")
			this.history.addAssistant(turn.id, prompt.text);
		// Fix round 1 (K): an unknown content boundary records no prompt, so no wait (fail
		// closed); task 9's re-review (addition B): audited with the source only, never text.
		if (prompt.content === "" || !prompt.text.startsWith(prompt.content)) {
			await this.audit("prompt_unmatched", { source: prompt.source });
			return true;
		}
		turn.promptFor = {
			action_id: prompt.action_id,
			content_end: before + wordCount(prompt.content),
			...(prompt.source === "code" ? { source: "code" as const } : {}),
		};
		return true;
	}

	async audit(action: string, data: Record<string, unknown>): Promise<void> {
		if (this.mode === "spool" || this.callId === "") return;
		await recordAudit(this.services.db, {
			actor_type: "receptionist",
			action,
			call_id: this.callId,
			data,
			at: this.services.clock.now(),
		});
	}

	toolContext(): ToolContext {
		const call: CallContext = {
			call_id: this.callId,
			from_e164: this.callerId,
			latest_caller_seq: this.latestCallerSeq,
			...(this.isText ? { channel: "text" as const } : {}),
		};
		return {
			deps: this.services,
			call,
			ledger: this.ledger,
			call_ended: () => this.ended,
			transfers: {
				decided: (request_id) => {
					this.decidedTransfers.push(request_id);
				},
				withdrawn: () => this.withdrawnTransfers,
			},
		};
	}

	/** Stores the finished assistant turn (no database in spool mode) and returns its metrics. */
	async persistTurn(turn: TurnState): Promise<TurnMetrics> {
		const metrics = turn.timer.finish();
		const text = turn.texts.join(" ");
		// Task 9: set before the empty-text return, so a turn that says nothing clears it too.
		this.promptTurn =
			turn.promptFor === undefined
				? undefined
				: { turn_id: turn.id, ...turn.promptFor };
		// K-07: recorded in every mode, empty text included, before the turn row is written.
		this.emittedTurns.set(turn.id, text);
		if (text === "") return metrics;
		const index = this.transcript.findIndex((e) => e.turn_id === turn.id);
		const entry: TranscriptEntry = {
			role: "assistant",
			text,
			turn_id: turn.id,
			// A turn stored again (after a failed write) keeps its identity.
			row_id: this.transcript[index]?.row_id ?? this.services.ids.uuid(),
		};
		if (index < 0) this.transcript.push(entry);
		else this.transcript[index] = entry;
		// Fix round 2, smaller item 1: nothing is written while an outage waits to be handled.
		if (this.mode !== "spool" && this.callId !== "" && !this.pendingSpool) {
			const row = await appendTurn(this.services, this.callId, {
				id: entry.row_id,
				role: "assistant",
				// EC-2: words produced after the call ended were spoken to no one.
				kind: this.ended ? "event" : "speech",
				text,
				// BR-5: until the transport reports it, a spoken turn is not known to have been heard.
				metrics: {
					...metrics,
					...(this.isText ? {} : { heard: "unconfirmed" }),
				},
			});
			this.turnRows.set(turn.id, row.id);
		}
		return metrics;
	}

	elapsedCallMs(): number {
		return this.services.clock.now().getTime() - this.startedAtMs;
	}
}

/** Words of `text` under the word-prefix rule (keyless tokens such as a dash are not counted). */
export function wordCount(text: string): number {
	return matchWordPrefix("", text, false)?.total ?? 0;
}
