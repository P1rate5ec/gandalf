import { FactLedger } from "../domain/safety/index.js";
import type { CallEndReason } from "../domain/shared/enums.js";
import { recordAudit } from "../services/audit.js";
import { callerIdOrNull } from "../services/caller_id.js";
import { appendTurn } from "../services/calls.js";
import type { ServiceDeps } from "../services/deps.js";
import type { CallContext, ToolContext } from "../tools/registry.js";
import { FallbackConversation } from "./fallback_mode.js";
import { History } from "./history.js";
import { TurnTimer } from "./metrics.js";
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
}

/** One assistant turn being produced. */
export class TurnState {
	readonly texts: string[] = [];
	readonly actions: CallAction[] = [];
	/** SAFE_REPLACEMENT_LINE spoken in this turn (at most once). */
	replaced = false;
	readonly timer: TurnTimer;

	constructor(
		readonly id: string,
		now: () => number,
	) {
		this.timer = new TurnTimer(now);
	}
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
	lastConfidence: number | undefined;
	lastInputKind: CallContext["last_input_kind"] = "none";
	callerInputs = 0;
	silenceCount = 0;
	substantiveSpeech = false;
	greeted = false;
	disclosureSpoken = false;
	/** The database failed outside a turn (noteSpoken); the next turn enters spool mode. */
	pendingSpool = false;
	emergencyDelivered = false;
	isUrgent = false;
	callerAskedForHuman = false;
	awaitingTransfer = false;
	hungUp = false;
	endReasonOverride: CallEndReason | undefined;
	llmFailureKind: string | undefined;
	spoolWritten = false;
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
	toolCalls = 0;
	/** The previous caller speech turn, for cross-turn card redaction (R-15). */
	lastCallerTurn:
		| {
				text: string;
				row_id?: string;
				transcript_index: number;
				in_history: boolean;
		  }
		| undefined;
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

	get services(): ServiceDeps {
		return this.deps.services;
	}

	beginTurn(): TurnState {
		this.turnCounter++;
		return new TurnState(`turn-${this.turnCounter}`, this.deps.monotonic_ms);
	}

	/** One sentence out to the transport. Every caller of this either guarded the text or built it in code. */
	emit(turn: TurnState, text: string): OutputEvent {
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
			last_input_kind: this.lastInputKind,
		};
		if (this.lastConfidence !== undefined)
			call.last_caller_confidence = this.lastConfidence;
		return { deps: this.services, call, ledger: this.ledger };
	}

	/** Stores the finished assistant turn (no database in spool mode) and returns its metrics. */
	async persistTurn(turn: TurnState): Promise<TurnMetrics> {
		const metrics = turn.timer.finish();
		const text = turn.texts.join(" ");
		// K-07: recorded in every mode, empty text included, before the turn row is written.
		this.emittedTurns.set(turn.id, text);
		if (text === "") return metrics;
		const index = this.transcript.findIndex((e) => e.turn_id === turn.id);
		const entry: TranscriptEntry = {
			role: "assistant",
			text,
			turn_id: turn.id,
		};
		if (index < 0) this.transcript.push(entry);
		else this.transcript[index] = entry;
		if (this.mode !== "spool" && this.callId !== "") {
			const row = await appendTurn(this.services, this.callId, {
				role: "assistant",
				kind: "speech",
				text,
				metrics: { ...metrics },
			});
			this.turnRows.set(turn.id, row.id);
		}
		return metrics;
	}

	elapsedCallMs(): number {
		return this.services.clock.now().getTime() - this.startedAtMs;
	}
}
