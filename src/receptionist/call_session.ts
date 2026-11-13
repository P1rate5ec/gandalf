import { redactCardNumbers } from "../domain/safety/index.js";
import type { CallEndReason } from "../domain/shared/enums.js";
import {
	markTurnSpoken,
	recordDisclosure,
	startCall,
} from "../services/calls.js";
import { noteReadBackSpoken } from "../services/pending_actions.js";
import { checkSpendCaps } from "../services/spend_caps.js";
import {
	DependencyUnavailableError,
	isDatabaseUnavailable,
} from "./dependency_error.js";
import {
	enterSpoolMode,
	FINALIZE_FAILED_REASON,
	GREETING_FAILED_REASON,
	markSpendCapFallback,
	SPOOL_REASON,
	type SpendCapEntry,
	saveFallbackCapture,
	speakSpendCapIntro,
} from "./fallback_flow.js";
import {
	finalizeWithDatabase,
	spoolSummary,
	writeSpoolOnce,
} from "./finalize.js";
import { buildGreeting } from "./greeting.js";
import { handleCallerInput, modelTurn } from "./input_handlers.js";
import { EVENTS, LINES } from "./lines.js";
import { buildTurnContext } from "./prompt.js";
import { SessionCore, type TurnState } from "./session_core.js";
import { coveredText, matchWordPrefix } from "./spoken_prefix.js";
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
	return new ReceptionistSession(deps, params);
}

class ReceptionistSession implements CallSession {
	private readonly core: SessionCore;
	private ending: Promise<CallSummary> | undefined;
	/** Task 3c: the turn that ran the greeting (greet()'s, or the first input's), and whether it finished. */
	private greetingTurn: TurnState | undefined;
	private greetingDone = false;

	constructor(deps: CallSessionDeps, params: CallSessionParams) {
		this.core = new SessionCore(deps, params);
	}

	get callId(): string {
		return this.core.callId;
	}

	greet(): AsyncIterable<OutputEvent> {
		return this.runTurn((turn) => this.greeting(turn));
	}

	handleInput(input: CallerInput): AsyncIterable<OutputEvent> {
		return this.runTurn((turn) => this.input(turn, input));
	}

	noteTransferResult(
		result: "connected" | "failed",
	): AsyncIterable<OutputEvent> {
		return this.runTurn((turn) => this.transferResult(turn, result));
	}

	noteSpoken(
		turnId: string,
		spoken: { text: string; was_interrupted: boolean },
	): Promise<SpokenResult> {
		return this.applySpokenReport(turnId, spoken);
	}

	/**
	 * K-07: a report is accepted only when it is a word-prefix of the turn's emitted text, and
	 * never covers more words than the turn's last accepted report (an equal one is a no-op).
	 * The stored text is the covered EMITTED words, never the reported ones. The report is
	 * applied whole or not at all (ruling K): the in-memory history, transcript and
	 * reportedWords change only after the writes succeeded, so a report that threw can be sent
	 * again. A database outage keeps the earlier behaviour: the report is applied in memory and
	 * the next turn spools.
	 */
	async applySpokenReport(
		turnId: string,
		spoken: { text: string; was_interrupted: boolean },
	): Promise<SpokenResult> {
		const { core } = this;
		const emitted = core.emittedTurns.get(turnId);
		if (emitted === undefined) return { ok: false, code: "unknown_turn" };
		const match = matchWordPrefix(spoken.text, emitted, spoken.was_interrupted);
		if (match === undefined) return { ok: false, code: "not_a_prefix" };
		const last = core.reportedWords.get(turnId);
		if (last !== undefined && match.covered > last)
			return { ok: false, code: "not_shorter" };
		if (last === match.covered) return { ok: true };
		const text = redactCardNumbers(coveredText(emitted, match.covered)).text;
		const rowId = core.turnRows.get(turnId);
		if (rowId !== undefined && core.mode !== "spool") {
			try {
				await markTurnSpoken(core.services, rowId, {
					text,
					was_interrupted: spoken.was_interrupted,
				});
				// R-05 extended (T-04): a read-back becomes confirmable only once heard.
				await noteReadBackSpoken(core.services, {
					call_id: core.callId,
					turn_row_id: rowId,
					spoken_text: text,
				});
			} catch (error) {
				if (!isDatabaseUnavailable(error)) throw error;
				core.pendingSpool = true;
			}
		}
		const entry = core.transcript.find((e) => e.turn_id === turnId);
		if (entry !== undefined) entry.text = text;
		core.history.rewriteTurn(turnId, text, spoken.was_interrupted);
		core.reportedWords.set(turnId, match.covered);
		return { ok: true };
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

	private async finish(reason: CallEndReason): Promise<CallSummary> {
		const { core } = this;
		const finalReason = core.endReasonOverride ?? reason;
		core.hungUp = true;
		if (core.mode === "spool" || core.callId === "") {
			await writeSpoolOnce(core, SPOOL_REASON);
			return spoolSummary(core, finalReason);
		}
		try {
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
						error_class: error instanceof Error ? error.name : typeof error,
					},
					"end-of-call write failed; spooling the lead",
				);
				core.spoolReason = FINALIZE_FAILED_REASON;
			}
			core.mode = "spool";
			await writeSpoolOnce(core, SPOOL_REASON);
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
	): AsyncGenerator<OutputEvent> {
		const { core } = this;
		const turn = core.beginTurn();
		try {
			yield* body(turn);
		} catch (error) {
			const inGreeting = this.greetingTurn === turn && !this.greetingDone;
			yield* this.recover(turn, error, inGreeting);
		}
		let metrics: Awaited<ReturnType<SessionCore["persistTurn"]>>;
		try {
			metrics = await core.persistTurn(turn);
		} catch (error) {
			yield* this.recover(turn, error, this.greetingTurn === turn);
			metrics = await core.persistTurn(turn);
		}
		if (turn.texts.length > 0 || metrics.llm_calls > 0)
			core.metrics.push(metrics);
		for (const action of turn.actions) yield { type: "action", action };
		yield { type: "turn_end", turn_id: turn.id, metrics };
	}

	/** An outage always spools; any other error spools only when the greeting broke (Task 3c), else it propagates. */
	private async *recover(
		turn: TurnState,
		error: unknown,
		greetingBroke: boolean,
	): AsyncGenerator<OutputEvent> {
		const { core } = this;
		if (!isDatabaseUnavailable(error)) {
			if (!greetingBroke) throw error;
			// The class only, never the message: it may carry caller data.
			core.deps.logger?.warn(
				{
					call_id: core.callId,
					event: "greeting_failed",
					error_class: error instanceof Error ? error.name : typeof error,
				},
				"greeting failed; spooling the lead",
			);
			core.spoolReason = GREETING_FAILED_REASON;
		}
		yield* enterSpoolMode(core, turn, error);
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
			});
			const { over } = verdict;
			if (over !== null) entry = { ...verdict, over };
		} catch (error) {
			if (isDatabaseUnavailable(error)) throw error;
			entry = {
				over: "check_failed",
				error_class: error instanceof Error ? error.name : typeof error,
			};
		}
		core.history.addEvent(
			buildTurnContext(services.config, services.clock.now()),
		);
		if (entry !== undefined) await markSpendCapFallback(core, entry);
		yield* core.speakCode(
			turn,
			buildGreeting(services.config, { openQuestion: entry === undefined }),
		);
		core.disclosureSpoken = true;
		await recordDisclosure(
			services,
			call.id,
			services.config.disclosure.wording_version,
		);
		if (entry !== undefined) yield* speakSpendCapIntro(core, turn);
		this.greetingDone = true;
	}

	private async *input(
		turn: TurnState,
		input: CallerInput,
	): AsyncGenerator<OutputEvent> {
		const { core } = this;
		if (!core.greeted) yield* this.greeting(turn);
		if (core.hungUp || core.awaitingTransfer) return;
		if (core.pendingSpool) {
			core.pendingSpool = false;
			throw new DependencyUnavailableError("database failed after a turn");
		}
		yield* handleCallerInput(core, turn, input);
	}

	/** R-12: a connected transfer ends the call; a failed one continues with callback capture. */
	private async *transferResult(
		turn: TurnState,
		result: "connected" | "failed",
	): AsyncGenerator<OutputEvent> {
		const { core } = this;
		if (!core.awaitingTransfer) return;
		core.awaitingTransfer = false;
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
