import type { CallEndReason } from "../domain/shared/enums.js";
import { recordDisclosure, startCall } from "../services/calls.js";
import { checkSpendCaps } from "../services/spend_caps.js";
import { requirePublicRegistry } from "../tools/registry.js";
import { keepInputAfterEnd } from "./after_end.js";
import { keepLateInput, keepUnhandledInput } from "./caller_input.js";
import { settleCardWithdrawals } from "./card_withdrawal.js";
import { resumeHeldChat, suspendHeldChat } from "./chat_hold.js";
import { settleCutTurn } from "./cut_turn.js";
import {
	DependencyUnavailableError,
	isDatabaseUnavailable,
} from "./dependency_error.js";
import { quietAfterEnd } from "./ended_turn.js";
import { expectOf } from "./expect.js";
import {
	enterSpoolMode,
	enterSpoolModeQuietly,
	errorClass,
	FINALIZE_FAILED_REASON,
	GREETING_FAILED_REASON,
	markSpendCapFallback,
	SPOOL_REASON,
	type SpendCapEntry,
	saveFallbackCapture,
	speakSpendCapIntro,
} from "./fallback_flow.js";
import {
	captureUnwritten,
	finalizeWithDatabase,
	retryCapture,
	spoolSummary,
	writeSpoolAtEnd,
} from "./finalize.js";
import { buildGreeting } from "./greeting.js";
import { handleCallerInput, modelTurn } from "./input_handlers.js";
import { EVENTS, LINES } from "./lines.js";
import { callbackIfCaptured } from "./model_turn.js";
import { ownerRequestsTurn } from "./owner_requests.js";
import { buildTurnContext } from "./prompt.js";
import { SessionCore, type TurnState } from "./session_core.js";
import { startSpendCapAlerts } from "./spend_cap_alert.js";
import { applySpokenReport } from "./spoken_report.js";
import type {
	CallerInput,
	CallSession,
	CallSessionDeps,
	CallSessionParams,
	CallSummary,
	DroppedReportCode,
	OutputEvent,
	SpokenResult,
} from "./types.js";

export type {
	CallAction,
	CallerInput,
	CallSession,
	CallSessionDeps,
	CallSessionParams,
	CallSummary,
	OutputEvent,
	SpokenResult,
	TurnMetrics,
} from "./types.js";

/**
 * The provider-independent brain of one call. It exchanges text and events with a
 * voice transport; it never sees audio.
 *
 * End reason: when the session itself ended the call (end_call, silence close,
 * limit, completed fallback, a connected transfer), that reason wins over the one
 * the transport passes to end(); otherwise the transport's reason is used.
 */
export function createCallSession(
	deps: CallSessionDeps,
	params: CallSessionParams,
): CallSession {
	const registry = requirePublicRegistry(deps.registry); // D-030: first, before anything else
	return new ReceptionistSession({ ...deps, registry }, params);
}

/** BR-1: a turn's events until it is cut; counts the sentences the transport took. */
async function* untilDeaf(
	turn: TurnState,
	events: AsyncIterable<OutputEvent>,
): AsyncGenerator<OutputEvent> {
	for await (const event of events) {
		if (turn.interrupted) continue;
		if (event.type === "say") turn.delivered++;
		yield event;
	}
}

class ReceptionistSession implements CallSession {
	private readonly core: SessionCore;
	private ending: Promise<CallSummary> | undefined;
	/** Task 3c: the turn that ran the greeting (greet()'s, or the first input's), and whether it finished. */
	private greetingTurn: TurnState | undefined;
	private greetingDone = false;
	/**
	 * Task 13b Parts D and M: the input whose turn entered spool mode before handling it (its
	 * greeting threw, or a pending outage was raised); kept and screened by recover().
	 */
	private unhandledInput: CallerInput | undefined;

	constructor(deps: CallSessionDeps, params: CallSessionParams) {
		this.core = new SessionCore(deps, params);
	}

	get callId(): string {
		return this.core.callId;
	}

	greet(signal?: AbortSignal): AsyncIterable<OutputEvent> {
		return quietAfterEnd(
			this.core,
			this.runTurn((turn) => this.greeting(turn), signal),
		);
	}

	handleInput(
		input: CallerInput,
		signal?: AbortSignal,
	): AsyncIterable<OutputEvent> {
		return quietAfterEnd(
			this.core,
			this.runTurn((turn) => this.input(turn, input), signal),
		);
	}

	noteTransferResult(
		result: "connected" | "failed",
		signal?: AbortSignal,
	): AsyncIterable<OutputEvent> {
		return quietAfterEnd(
			this.core,
			this.runTurn((turn) => this.transferResult(turn, result), signal),
		);
	}

	ownerTurn(signal?: AbortSignal): AsyncIterable<OutputEvent> {
		return quietAfterEnd(
			this.core,
			this.runTurn((turn) => this.owner(turn), signal),
		);
	}

	get ownerHolds(): boolean {
		return this.core.ownerHolds;
	}

	/** D-175: see CallSession.resumeHeld (chat_hold.ts). */
	async resumeHeld(call_id: string): Promise<boolean> {
		if (
			this.ending !== undefined ||
			!(await resumeHeldChat(this.core, call_id))
		)
			return false;
		this.greetingDone = true;
		return true;
	}

	/** D-175: see CallSession.suspendHeld (chat_hold.ts). */
	async suspendHeld(): Promise<boolean> {
		return this.ending === undefined && (await suspendHeldChat(this.core));
	}

	noteSpoken(
		turnId: string,
		spoken: { text: string; was_interrupted: boolean },
	): Promise<SpokenResult> {
		return this.applySpokenReport(turnId, spoken);
	}

	/** K-07 and Task 9: the report body, shared by /spoken and an embedded report (spoken_report.ts). */
	applySpokenReport(
		turnId: string,
		spoken: { text: string; was_interrupted: boolean },
	): Promise<SpokenResult> {
		return applySpokenReport(this.core, turnId, spoken);
	}

	/** Ruling L: the session's own audit path skips spool mode and a missing call row; also skip a pending outage. */
	async auditDroppedReport(code: DroppedReportCode): Promise<void> {
		if (this.core.pendingSpool) return;
		try {
			await this.core.audit("spoken_report_refused", { code });
		} catch {
			// best effort: a failed audit never costs the caller the input
		}
	}

	unreportedTurn(): string | undefined {
		const { core } = this;
		let lastSpoken: string | undefined;
		for (const [turnId, text] of core.emittedTurns)
			if (text !== "") lastSpoken = turnId;
		return lastSpoken === undefined || core.reportedWords.has(lastSpoken)
			? undefined
			: lastSpoken;
	}

	end(reason: CallEndReason): Promise<CallSummary> {
		this.ending ??= this.finish(reason);
		return this.ending;
	}

	/** Task 15 (OR-4, EC-8): the ended call's capture has not reached the spool yet. */
	captureUnwritten(): boolean {
		return captureUnwritten(this.core);
	}

	/** Task 15 (EC-8): one more try at the unwritten capture; true once nothing is left to write. */
	retryCapture(): Promise<boolean> {
		return retryCapture(this.core);
	}

	private async finish(reason: CallEndReason): Promise<CallSummary> {
		const { core } = this;
		const finalReason = core.endReasonOverride ?? reason;
		core.hungUp = true;
		core.ended = true;
		// Fix round 2, smaller item 1: an outage still waiting (no turn or transfer result came)
		// spools the call; its words and any emergency are only in memory.
		if (core.pendingSpool && core.mode !== "spool") {
			core.pendingSpool = false;
			enterSpoolModeQuietly(
				core,
				new DependencyUnavailableError("an outage was pending at the end"),
			);
		}
		if (core.mode === "spool" || core.callId === "") {
			await writeSpoolAtEnd(core, SPOOL_REASON);
			return spoolSummary(core, finalReason);
		}
		try {
			// A card's digits leave storage before anything of the call is settled from it.
			await settleCardWithdrawals(core);
			if (
				core.mode === "fallback" &&
				!core.fallbackSaved &&
				core.fallback.hasAnything()
			) {
				await saveFallbackCapture(core);
				core.fallbackSaved = true;
			}
			return await finalizeWithDatabase(core, finalReason);
		} catch (error) {
			// Task 8 (invariant 7): any error here spools the call; only memory holds it now.
			if (!isDatabaseUnavailable(error)) {
				// The class only, never the message: it may carry caller data.
				core.deps.logger?.warn(
					{
						call_id: core.callId,
						event: "finalize_failed",
						error_class: errorClass(error),
					},
					"end-of-call write failed; spooling the lead",
				);
				core.spoolReason = FINALIZE_FAILED_REASON;
			}
			core.mode = "spool";
			await writeSpoolAtEnd(core, SPOOL_REASON);
			return spoolSummary(core, finalReason);
		}
	}

	/**
	 * Runs one assistant turn: body, persistence, actions, turn_end. A database outage anywhere
	 * enters spool mode; so does any other error inside the greeting or while persisting the
	 * turn that ran it (invariant 7). Every other error propagates.
	 */
	private async *runTurn(
		body: (turn: TurnState) => AsyncGenerator<OutputEvent>,
		signal: AbortSignal | undefined,
	): AsyncGenerator<OutputEvent> {
		const { core } = this;
		const turn = core.beginTurn(signal);
		try {
			yield* untilDeaf(turn, body(turn));
		} catch (error) {
			const inGreeting = this.greetingTurn === turn && !this.greetingDone;
			yield* untilDeaf(turn, this.recover(turn, error, inGreeting));
		}
		settleCutTurn(core, turn);
		let metrics: Awaited<ReturnType<SessionCore["persistTurn"]>>;
		try {
			metrics = await core.persistTurn(turn);
		} catch (error) {
			yield* untilDeaf(
				turn,
				this.recover(turn, error, this.greetingTurn === turn),
			);
			metrics = await core.persistTurn(turn);
		}
		// Cut while the row was written: every sentence was sent, but no action takes effect.
		settleCutTurn(core, turn);
		if (!turn.interrupted && turn.texts.length > 0) core.unanswered = false;
		if (turn.texts.length > 0 || metrics.llm_calls > 0)
			core.metrics.push(metrics);
		for (const action of turn.actions) yield { type: "action", action };
		const expect = expectOf(core, turn);
		yield { type: "turn_end", turn_id: turn.id, expect, metrics };
	}

	/** An outage always spools; any other error spools only when the greeting broke (Task 3c), else it propagates. */
	private async *recover(
		turn: TurnState,
		error: unknown,
		greetingBroke: boolean,
	): AsyncGenerator<OutputEvent> {
		const { core } = this;
		const unhandled = this.unhandledInput;
		this.unhandledInput = undefined;
		if (!isDatabaseUnavailable(error)) {
			if (!greetingBroke) throw error;
			// The class only, never the message: it may carry caller data.
			core.deps.logger?.warn(
				{
					call_id: core.callId,
					event: "greeting_failed",
					error_class: errorClass(error),
				},
				"greeting failed; spooling the lead",
			);
			core.spoolReason = GREETING_FAILED_REASON;
		}
		yield* enterSpoolMode(
			core,
			turn,
			error,
			unhandled === undefined
				? undefined
				: () => keepUnhandledInput(core, turn, unhandled),
		);
	}

	private async *greeting(turn: TurnState): AsyncGenerator<OutputEvent> {
		const { core } = this;
		if (core.greeted) return;
		core.greeted = true;
		this.greetingTurn = turn;
		const { services, params } = core;
		core.startedAtMs = services.clock.now().getTime();
		const { call } = await startCall(services, params);
		core.callId = call.id;
		// H-1: from here on the stored, normalised caller ID is the only identity.
		core.callerId = call.fromE164;
		core.fallback.setCallerId(call.fromE164);
		core.startedAtMs = call.startedAt.getTime();
		// O-6 (T-10): spend caps per caller number and per day, checked before any model request.
		// A check that fails for any reason but an outage is a capped call (invariant 7).
		let entry: SpendCapEntry | undefined;
		try {
			const verdict = await checkSpendCaps(services, {
				call_id: call.id,
				from_e164: call.fromE164,
				started_at: call.startedAt,
				provider: call.provider,
			});
			const { over } = verdict;
			if (over !== null) entry = { ...verdict, over };
		} catch (error) {
			if (isDatabaseUnavailable(error)) throw error;
			entry = {
				over: "check_failed",
				error_class: errorClass(error),
			};
		}
		core.history.addEvent(
			buildTurnContext(services.config, services.clock.now()),
		);
		if (entry !== undefined) await markSpendCapFallback(core, entry);
		startSpendCapAlerts(core, call, entry); // D-030: never awaited here (CR-3)
		try {
			yield* core.speakCode(
				turn,
				buildGreeting(services.config, {
					openQuestion: entry === undefined && !core.isText,
					text: core.isText,
				}),
			);
		} finally {
			// BR-1: a greeting cut before its first sentence was sent disclosed nothing; it is owed.
			// (In a finally: a reader that stops after that sentence has heard the disclosure.)
			if (!turn.interrupted || turn.delivered > 0) await this.disclosed();
		}
		if (entry !== undefined) yield* speakSpendCapIntro(core, turn);
		this.greetingDone = true;
	}

	private async *input(
		turn: TurnState,
		input: CallerInput,
	): AsyncGenerator<OutputEvent> {
		const { core } = this;
		if (!core.greeted) {
			try {
				yield* this.greeting(turn);
			} catch (error) {
				// Task 13b Part D: the input is not lost with the greeting.
				this.unhandledInput = input;
				throw error;
			}
		}
		// The transport ended the call (end()): nothing after that is a turn of it, but the words
		// are screened and kept (Task 13c, R13B-9), while end() runs and after it resolved.
		if (this.ending !== undefined) {
			await keepInputAfterEnd(core, input);
			return;
		}
		// Task 13b Part M: a pending transfer or the brain's hang-up stands, but the words are
		// screened and kept.
		if (core.hungUp || core.awaitingTransfer) {
			yield* keepLateInput(core, turn, input);
			return;
		}
		if (core.pendingSpool) {
			core.pendingSpool = false;
			// Task 13b Part M: the input is kept and screened before the apology.
			this.unhandledInput = input;
			throw new DependencyUnavailableError("database failed after a turn");
		}
		if (!core.disclosureSpoken && core.mode !== "spool") {
			yield* core.speakCode(turn, [
				core.services.config.disclosure.ai_disclosure_text,
			]);
			if (!turn.interrupted) await this.disclosed();
		}
		yield* handleCallerInput(core, turn, input);
	}

	/** D-165: only the owner's requests; nothing before the greeting or after the end. */
	private async *owner(turn: TurnState): AsyncGenerator<OutputEvent> {
		if (!this.core.greeted || this.ending !== undefined) return;
		yield* ownerRequestsTurn(this.core, turn);
	}

	private async disclosed(): Promise<void> {
		const { core } = this;
		core.disclosureSpoken = true;
		await recordDisclosure(
			core.services,
			core.callId,
			core.services.config.disclosure.wording_version,
		);
	}

	/** R-12: a connected transfer ends the call; a failed one continues with callback capture. */
	private async *transferResult(
		turn: TurnState,
		result: "connected" | "failed",
	): AsyncGenerator<OutputEvent> {
		const { core } = this;
		if (!core.awaitingTransfer) return;
		core.awaitingTransfer = false;
		// BR-3: the result came after `/end`: it is recorded, nothing is said and no model is asked.
		if (this.ending !== undefined) {
			await core.audit(`transfer_${result}`, { after_end: true });
			if (result === "failed")
				await callbackIfCaptured(core, "the transfer was not answered", true);
			return;
		}
		if (core.pendingSpool) {
			// Fix round 2, smaller item 1: an outage during the transfer. A connected transfer
			// ends the call quietly in spool mode; a failed one goes to the apology and capture.
			core.pendingSpool = false;
			const outage = new DependencyUnavailableError(
				"database failed during a transfer",
			);
			if (result === "failed") throw outage;
			core.endReasonOverride = "transferred";
			core.hungUp = true;
			enterSpoolModeQuietly(core, outage);
			return;
		}
		if (result === "connected") {
			core.endReasonOverride = "transferred";
			core.hungUp = true;
			await core.audit("transfer_connected", {});
			return;
		}
		await core.audit("transfer_failed", {});
		yield* core.speakCode(turn, [LINES.transfer_failed]);
		core.history.addEvent(EVENTS.transfer_failed);
		yield* modelTurn(core, turn);
	}
}
