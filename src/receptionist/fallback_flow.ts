import type {
	LlmErrorKind,
	RefusalCategory,
	UnusableReason,
} from "../adapters/llm/port.js";
import {
	saveConfirmedCallerDetails,
	saveUnverifiedCallerDetails,
} from "../services/contacts.js";
import { ServiceError } from "../services/deps.js";
import { upsertTaskForCall } from "../services/intake.js";
import type { SpendCap, SpendCapVerdict } from "../services/spend_caps.js";
import { capLabel, writeSpoolOnce } from "./finalize.js";
import { LINES } from "./lines.js";
import type { SessionCore, TurnState } from "./session_core.js";
import type { CallerInput, OutputEvent } from "./types.js";

export const SPOOL_REASON = "database_unavailable";
/** Task 3c (invariant 7): the spool reason when a non-outage error broke the greeting. */
export const GREETING_FAILED_REASON = "greeting_failed";
/** Task 8 (invariant 7): the spool reason when a non-outage error broke the end-of-call write. */
export const FINALIZE_FAILED_REASON = "finalize_failed";

/** Task 13b Part G: an error's class name (a wrapped driver error is not "Error"), never its message. */
export function errorClass(error: unknown): string {
	return error instanceof Error ? error.constructor.name : typeof error;
}

/**
 * Spool mode without a word to the caller (Task 13b Part M: an outage on a late input after the
 * brain hung up). Logged like every entry, with the reason code (Part B) and the error's class.
 */
export function enterSpoolModeQuietly(core: SessionCore, error: unknown): void {
	core.mode = "spool";
	if (core.callId === "") core.callId = core.services.ids.uuid();
	core.deps.logger?.warn(
		{
			call_id: core.callId,
			event: "spool_mode_entered",
			reason: core.spoolReason ?? SPOOL_REASON,
			error_class: errorClass(error),
		},
		"spool mode entered; capturing the lead",
	);
}

/** R-13: two failed model calls (or one after partial speech) switch the call to deterministic fallback for good. */
export async function* enterLlmFallback(
	core: SessionCore,
	turn: TurnState,
	failure: {
		error_kind: LlmErrorKind;
		error_class: string;
		unusable_reason?: UnusableReason;
		refusal_category?: RefusalCategory;
	},
): AsyncGenerator<OutputEvent> {
	core.mode = "fallback";
	core.llmFailureKind = failure.error_kind;
	core.deps.logger?.warn(
		{ call_id: core.callId, event: "llm_fallback_entered", ...failure },
		"model failed; deterministic fallback",
	);
	await core.audit("llm_fallback_entered", fallbackAuditData(failure));
	const step = core.fallback.start(LINES.llm_fallback_apology);
	yield* core.speakCode(turn, step.lines);
	turn.actions.push(...step.actions);
}

/**
 * SA-2: the audit row's fields. An unusable response adds its reason (fixed words) and, for a
 * refusal, its category (null when the provider gave none); a timeout, rate limit or outage keeps
 * the kind and class only. Nothing of the model's text is in any of them.
 */
function fallbackAuditData(
	failure: Parameters<typeof enterLlmFallback>[2],
): Record<string, unknown> {
	const { error_kind, error_class, unusable_reason } = failure;
	if (error_kind !== "invalid_response" || unusable_reason === undefined)
		return { error_kind, error_class };
	return {
		error_kind,
		error_class,
		unusable_reason,
		...(unusable_reason === "stop_refusal"
			? { refusal_category: failure.refusal_category ?? null }
			: {}),
	};
}

/** O-6 (T-10): why a call starts in the code-only fallback: a cap is over, or the cap check failed. */
export type SpendCapEntry =
	| (SpendCapVerdict & { over: SpendCap })
	| { over: "check_failed"; error_class: string };

/**
 * O-6 (T-10): before the first greeting sentence. Sets the fallback mode and the failure
 * kind before the audit is awaited, so even an outage while writing it leaves a call that
 * makes no model request. Speaks nothing. No task is raised here: one comes only from
 * saveFallbackCapture, when the caller gave a name or a number.
 */
export async function markSpendCapFallback(
	core: SessionCore,
	entry: SpendCapEntry,
): Promise<void> {
	core.mode = "fallback";
	if (entry.over === "check_failed") {
		core.llmFailureKind = "spend_cap_check_failed";
		// Logged before the audit so the operator's signal survives a failed audit write.
		core.deps.logger?.warn(
			{
				call_id: core.callId,
				event: "spend_cap_check_failed",
				error_class: entry.error_class,
			},
			"spend cap check failed; treating the call as capped",
		);
		await core.audit("spend_cap_check_failed", {
			error_class: entry.error_class,
		});
		return;
	}
	core.llmFailureKind = "spend_cap";
	await core.audit("spend_cap_reached", {
		cap: entry.over,
		calls_from_number: entry.calls_from_number,
		calls_total: entry.calls_total,
	});
}

/** O-6 (T-10): after the disclosure is recorded, the fallback machine's intro and first question. Changes no mode. */
export async function* speakSpendCapIntro(
	core: SessionCore,
	turn: TurnState,
): AsyncGenerator<OutputEvent> {
	const step = core.fallback.start(LINES.spend_cap_intro);
	yield* core.speakCode(turn, step.lines);
	turn.actions.push(...step.actions);
}

/**
 * R-13: the database is unavailable. From here on nothing touches the database: the
 * transcript stays in memory, name and number are collected by the fallback machine,
 * and one SpoolRecord is appended once they are known (or at end).
 * Task 13b Part D: `beforeApology` runs after the disclosure and before the apology (the
 * caller's input that arrived before a greeting that failed: kept and screened).
 */
export async function* enterSpoolMode(
	core: SessionCore,
	turn: TurnState,
	error: unknown,
	beforeApology?: () => AsyncGenerator<OutputEvent>,
): AsyncGenerator<OutputEvent> {
	if (core.mode === "spool") {
		// Already capturing: an input the turn could not handle is still kept and screened.
		if (beforeApology !== undefined) yield* beforeApology();
		return;
	}
	enterSpoolModeQuietly(core, error);
	core.awaitingTransfer = false;
	turn.actions.splice(0, turn.actions.length);
	const lines: string[] = [];
	if (!core.disclosureSpoken) {
		lines.push(core.services.config.disclosure.ai_disclosure_text);
		core.disclosureSpoken = true;
	}
	if (beforeApology !== undefined) {
		yield* core.speakCode(turn, lines.splice(0, lines.length));
		yield* beforeApology();
	}
	if (core.fallback.currentState === "done") {
		lines.push(LINES.spool_apology, LINES.fallback_done);
		yield* core.speakCode(turn, lines);
		await writeSpoolOnce(core, SPOOL_REASON);
		hangUp(core, turn);
		return;
	}
	const step = core.fallback.start(LINES.spool_apology);
	yield* core.speakCode(turn, [...lines, ...step.lines]);
	turn.actions.push(...step.actions);
}

export function hangUp(core: SessionCore, turn: TurnState): void {
	if (turn.actions.some((a) => a.kind === "hangup")) return;
	turn.actions.push({ kind: "hangup" });
	core.hungUp = true;
	core.endReasonOverride ??= "assistant_hangup";
}

/** Saves what the fallback machine captured: the number verified only if the caller confirmed it. */
export async function saveFallbackCapture(core: SessionCore): Promise<void> {
	const captured = core.fallback.captured();
	const { services, callId } = core;
	if (captured.phone_e164 !== undefined) {
		if (captured.phone_confirmed) {
			try {
				await saveConfirmedCallerDetails(services, callId, {
					phone_e164: captured.phone_e164,
				});
			} catch (error) {
				if (!(error instanceof ServiceError)) throw error;
				await saveUnverifiedCallerDetails(services, callId, {
					phone_e164: captured.phone_e164,
				});
			}
		} else {
			await saveUnverifiedCallerDetails(services, callId, {
				phone_e164: captured.phone_e164,
			});
		}
	} else if (captured.phone_raw !== undefined) {
		await saveUnverifiedCallerDetails(services, callId, {
			phone_raw: captured.phone_raw,
		});
	}
	if (captured.name !== undefined) {
		await saveUnverifiedCallerDetails(services, callId, {
			full_name: captured.name,
		});
	}
	await upsertTaskForCall(services, callId, {
		kind: "callback",
		title: "Callback requested (assistant fallback)",
		body: `The assistant could not continue (${capLabel(core.llmFailureKind) ?? core.llmFailureKind ?? "unknown"}). Details were taken by the fallback script; the number is ${captured.phone_confirmed ? "confirmed by the caller" : "not confirmed"}.`,
		// F1: never the registry's "request did not go through" task, nor another writer's.
		match: "kind_and_title",
		actor: "system",
	});
}

/** One caller input in fallback or spool mode. */
export async function* handleFallbackInput(
	core: SessionCore,
	turn: TurnState,
	input: CallerInput,
): AsyncGenerator<OutputEvent> {
	const step = core.fallback.handle(input);
	yield* core.speakCode(turn, step.lines);
	turn.actions.push(...step.actions);
	if (!step.done) return;
	if (core.mode === "spool") await writeSpoolOnce(core, SPOOL_REASON);
	else await saveFallbackCapture(core);
	core.fallbackSaved = true;
	hangUp(core, turn);
}
