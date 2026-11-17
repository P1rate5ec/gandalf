import type { SpoolRecord } from "../adapters/spool/port.js";
import { redactCardNumbers } from "../domain/safety/index.js";
import type { CallEndReason } from "../domain/shared/enums.js";
import { closeUnfinishedActions } from "../services/action_settle.js";
import { callerIdOrNull } from "../services/caller_id.js";
import { endCall, getCallDetail } from "../services/calls.js";
import { upsertTaskForCall } from "../services/intake.js";
import type { SessionCore } from "./session_core.js";
import type { CallSummary } from "./types.js";

interface CallRecords {
	contact_id: string | null;
	is_urgent: boolean;
	lead_ids: string[];
	appointment_ids: string[];
	task_ids: string[];
	product_request_ids: string[];
}

/** Records the call touched, from its audit trail (ids only) plus product requests seen in tool results. */
async function collectRecords(core: SessionCore): Promise<CallRecords> {
	const detail = await getCallDetail(core.services, core.callId);
	if (!detail.ok) throw new Error("call disappeared before it was finalized");
	const ids = (entity: string, actions?: readonly string[]): string[] => [
		...new Set(
			detail.value.audit_events
				.filter(
					(e) =>
						e.entityType === entity &&
						e.entityId !== null &&
						(actions === undefined || actions.includes(e.action)),
				)
				.map((e) => e.entityId as string),
		),
	];
	return {
		contact_id: detail.value.call.contactId,
		is_urgent: detail.value.call.urgent || core.isUrgent,
		lead_ids: ids("lead", ["lead_created"]),
		appointment_ids: ids("appointment"),
		task_ids: ids("task", ["task_created"]),
		product_request_ids: [
			...new Set([...ids("product_request"), ...core.productRequestIds]),
		],
	};
}

/** Task 13b Part A: a capped call is labelled as a call limit, never as a model failure. */
const CAP_LABELS: Readonly<Record<string, string>> = {
	spend_cap: "call limit reached",
	spend_cap_check_failed: "call limit could not be checked",
};

/** The fixed label for a cap failure kind; undefined for any other kind (a real model failure). */
export function capLabel(kind: string | undefined): string | undefined {
	return kind !== undefined && Object.hasOwn(CAP_LABELS, kind)
		? CAP_LABELS[kind]
		: undefined;
}

/** Deterministic summary: counts and ids, no model, no caller words. */
export function summaryText(core: SessionCore, records: CallRecords): string {
	const callerTurns = core.transcript.filter((t) => t.role === "caller").length;
	const kind = core.llmFailureKind;
	const failure =
		kind === undefined
			? ""
			: ` (${capLabel(kind) ?? `model failure: ${kind}`})`;
	return [
		`Caller turns: ${callerTurns}.`,
		`Leads: ${records.lead_ids.length}.`,
		`Appointments: ${records.appointment_ids.length}.`,
		`Tasks: ${records.task_ids.length}.`,
		`Product requests: ${records.product_request_ids.length}.`,
		`Urgent: ${records.is_urgent ? "yes" : "no"}.`,
		`Mode at end: ${core.mode}${failure}.`,
	].join(" ");
}

/** End of call with a working database (R-03, R-06, J). */
export async function finalizeWithDatabase(
	core: SessionCore,
	reason: CallEndReason,
): Promise<CallSummary> {
	// Task 13: nothing commits here. Pending actions are closed; an unconfirmed request gets a
	// follow-up task; details are stored unverified once with the review task (R-06), never
	// when the caller rejected them.
	await closeUnfinishedActions(core.services, core.callId);
	let records = await collectRecords(core);
	if (
		core.substantiveSpeech &&
		records.lead_ids.length === 0 &&
		records.appointment_ids.length === 0 &&
		records.task_ids.length === 0
	) {
		await upsertTaskForCall(core.services, core.callId, {
			kind: "review_unverified",
			title: "Review call: the caller's need was not recorded",
			// Never overwrite a possible-duplicate review task of the same kind.
			match: "kind_and_title",
			body: "The assistant ended this call without a lead, appointment or task. Read the transcript.",
			actor: "system",
		});
		records = await collectRecords(core);
	}
	await endCall(core.services, core.callId, reason, summaryText(core, records));
	return {
		call_id: core.callId,
		end_reason: reason,
		...records,
		turn_count: core.transcript.length,
		metrics: [...core.metrics],
	};
}

export function buildSpoolRecord(
	core: SessionCore,
	reason: string,
): SpoolRecord {
	const captured = core.fallback.captured();
	const phone = captured.phone_e164 ?? captured.phone_raw;
	// Task 13b Part C: one spool_id per call, shared by every attempt (replay imports it once).
	core.spoolId ??= core.services.ids.uuid();
	return {
		spool_id: core.spoolId,
		recorded_at: core.services.clock.now().toISOString(),
		call: {
			provider: core.params.provider,
			provider_call_id: core.params.provider_call_id,
			from_e164: core.callerId,
			to_e164: callerIdOrNull(core.params.to_e164),
		},
		captured: {
			...(captured.name !== undefined ? { name: captured.name } : {}),
			...(phone !== undefined ? { phone } : {}),
		},
		turns: core.transcript.map((t) => ({
			role: t.role,
			text: redactCardNumbers(t.text).text,
		})),
		reason,
		// Task 13b Part I: the emergency path ran on this call; absent otherwise (as on old records).
		...(core.emergencyDelivered ? { urgent: true } : {}),
		// Task 13b Part Q: only a simulated session says so; a real call's record never does.
		...(core.params.is_simulated ? { simulated: true } : {}),
	};
}

/** Task 13c (R13C-4, OP-9): the waits before the second and third spool write at the end. */
const RETRY_DELAYS_MS: readonly number[] = [50, 200];

const sleep = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * One spool write, tried again after each of `delays`. The record is built at each try, so it
 * holds everything captured by then. A failure is logged (`spool_write_failed`: the call id and
 * the error's class, never its message or caller data) and never thrown: the capture stays in
 * the session for the next chance to write (a late input). True when a write resolved.
 */
async function appendRecord(
	core: SessionCore,
	reason: string,
	delays: readonly number[],
): Promise<boolean> {
	core.spoolAttempted = true;
	for (let attempt = 0; ; attempt++) {
		try {
			await core.deps.spool.append(
				buildSpoolRecord(core, core.spoolReason ?? reason),
			);
			core.spoolWritten = true;
			return true;
		} catch (error) {
			core.deps.logger?.warn(
				{
					call_id: core.callId,
					event: "spool_write_failed",
					error_class:
						error instanceof Error ? error.constructor.name : typeof error,
					attempt: attempt + 1,
				},
				"spool write failed; the capture is kept in memory",
			);
			const delay = delays[attempt];
			if (delay === undefined) return false;
			await sleep(delay);
		}
	}
}

/**
 * Appends one spool record per call during the call (the fallback finished), with
 * `core.spoolReason` when one was set. One try: the marker is set only after the append
 * resolves, so a write that did not land is written by end(); every attempt carries the call's
 * one spool_id (Part C).
 */
export async function writeSpoolOnce(
	core: SessionCore,
	reason: string,
): Promise<void> {
	if (core.spoolWritten) return;
	await appendRecord(core, reason, []);
}

/** Task 13c (OP-9): the write at the end of the call, tried a bounded number of times; never throws. */
export async function writeSpoolAtEnd(
	core: SessionCore,
	reason: string,
): Promise<void> {
	if (core.spoolWritten) return;
	await appendRecord(core, reason, RETRY_DELAYS_MS);
}

/**
 * Task 13b Part M, Task 13c: a late input added to a call in spool mode is written again with the
 * same spool_id (the replay applies every attempt's new content) once a write was started or the
 * call has ended (R13B-9, R13C-4: also when the earlier write failed or is still in flight).
 * Before that, the write that ends the call carries the words.
 */
export async function respoolIfWritten(
	core: SessionCore,
	reason: string,
): Promise<void> {
	if (!core.spoolWritten && !core.spoolAttempted && !core.ended) return;
	await appendRecord(core, reason, RETRY_DELAYS_MS);
}

export function spoolSummary(
	core: SessionCore,
	reason: CallEndReason,
): CallSummary {
	return {
		call_id: core.callId,
		end_reason: reason,
		contact_id: null,
		lead_ids: [],
		appointment_ids: [],
		task_ids: [],
		product_request_ids: [],
		is_urgent: core.isUrgent,
		turn_count: core.transcript.length,
		metrics: [...core.metrics],
	};
}
