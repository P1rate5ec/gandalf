import type { SpoolRecord } from "../adapters/spool/port.js";
import { redactCardNumbers } from "../domain/safety/index.js";
import type { CallEndReason } from "../domain/shared/enums.js";
import { SPAM_WORDS, type SpamReason } from "../domain/spam/index.js";
import { closeUnfinishedActions } from "../services/action_settle.js";
import { hasProposedAction } from "../services/call_ended.js";
import { callerIdOrNull } from "../services/caller_id.js";
import { endCall, getCallDetail } from "../services/calls.js";
import { upsertTaskForCall } from "../services/intake.js";
import { raiseNumberNotKept } from "../services/number_not_kept.js";
import { markCallSpam, screenCall } from "../services/spam_screen.js";
import { applyRecord } from "../services/spool_import.js";
import { bounded, type IoTimer, realIoTimer } from "./io_bound.js";
import { NOT_AN_INQUIRY_WORDS, notAnInquiry } from "./not_an_inquiry.js";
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
	// S-1: the fallback's number was withdrawn unconfirmed and no other given since.
	if (core.numberNotKept && !core.fallback.hasCapturedPhone())
		await raiseNumberNotKept(core.services, core.callId);
	const notInquiry = notAnInquiry(core);
	// D-188: screened by code before any task is made for the owner. An emergency is never spam,
	// and a screen that cannot be read screens nothing (never lose the lead).
	const before = await collectRecords(core);
	let spam: SpamReason | undefined;
	try {
		spam = await screenCall(core.services, {
			call_id: core.callId,
			caller_texts: core.transcript
				.filter((t) => t.role === "caller")
				.map((t) => t.text),
			lexicon: core.deps.lexicon,
			urgent: before.is_urgent,
			emergency_delivered: core.emergencyDelivered,
			asked_for_human: core.callerAskedForHuman,
			left_nothing:
				before.contact_id === null &&
				before.lead_ids.length === 0 &&
				before.appointment_ids.length === 0 &&
				before.task_ids.length === 0 &&
				before.product_request_ids.length === 0,
		});
	} catch {
		spam = undefined;
	}
	// BR-1: the caller left (or was cut off) before a word of the answer was sent.
	if (
		core.unanswered &&
		core.substantiveSpeech &&
		notInquiry === undefined &&
		spam === undefined
	)
		await upsertTaskForCall(core.services, core.callId, {
			kind: "follow_up",
			title: "Call ended before the caller's last words were answered",
			body: "The caller left while the assistant was still preparing its answer. Read the call record and follow up with the caller.",
			match: "kind_and_title",
			actor: "system",
		});
	let records = await collectRecords(core);
	const nothingRecorded =
		records.lead_ids.length === 0 &&
		records.appointment_ids.length === 0 &&
		records.task_ids.length === 0;
	// L-18: a wrong number or spam is labelled in the summary and the audit, with no task.
	const label =
		spam === undefined &&
		nothingRecorded &&
		!records.is_urgent &&
		records.contact_id === null
			? notInquiry
			: undefined;
	if (label !== undefined) await core.audit("not_an_inquiry", { label });
	if (
		core.substantiveSpeech &&
		nothingRecorded &&
		label === undefined &&
		spam === undefined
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
	// D-188: marked only while the stored call is not urgent; then the summary says why.
	const marked =
		spam !== undefined &&
		!records.is_urgent &&
		(await markCallSpam(core.services, core.callId, spam));
	const summary = summaryText(core, records);
	await endCall(
		core.services,
		core.callId,
		reason,
		marked && spam !== undefined
			? `${SPAM_WORDS[spam]} ${summary}`
			: label === undefined
				? summary
				: `${NOT_AN_INQUIRY_WORDS[label]} ${summary}`,
	);
	// EC-3/EC-4: a proposal that committed before `ended_at` was set is closed now; none can
	// commit after it (propose refuses an ended call under the call row's lock).
	if (await hasProposedAction(core.services.db, core.callId))
		await closeUnfinishedActions(core.services, core.callId);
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
			row_id: t.row_id,
		})),
		reason,
		// Task 13c round 2 (OR-1): this attempt replaces the call's earlier ones.
		attempt: ++core.spoolAttempts,
		// Task 13b Part I: the emergency path ran on this call; absent otherwise (as on old records).
		...(core.emergencyDelivered ? { urgent: true } : {}),
		// HR-4: a captured number was withdrawn as card digits; absent otherwise (no digits).
		...(core.phoneWithdrawn ? { phone_withdrawn: true } : {}),
		// N-1: read-backs of card digits the import must close before it settles the call (ids only).
		...(core.cardCompleted || core.withdrawnActions.size > 0
			? { withdrawn_actions: [...core.withdrawnActions].sort() }
			: {}),
		// S-1: the fallback's number was withdrawn unconfirmed, and no other was given since.
		...(core.numberNotKept && phone === undefined
			? { number_not_kept: true }
			: {}),
		// Task 13b Part Q: only a simulated session says so; a real call's record never does.
		...(core.params.is_simulated ? { simulated: true } : {}),
	};
}

/**
 * Task 13c (R13C-4, OP-9) and task 15 (OR-4, EC-8): tries of one write at the end of the call (or
 * of a late input after it), made at once. No timer: later tries ride the brain's clock-driven
 * tick (`retryCapture`), never a real-timer sleep here.
 */
const END_TRIES = 3;
/** The reason a retried capture carries when the session never set one (an outage). */
const SPOOL_RETRY_REASON = "database_unavailable";

const errorClass = (error: unknown): string =>
	error instanceof Error ? error.constructor.name : typeof error;

const timerOf = (core: SessionCore): IoTimer =>
	core.deps.io_timer ?? realIoTimer;

/** Nothing captured since `record` was built: it holds the whole capture. */
const isLatest = (core: SessionCore, record: SpoolRecord, turns: number) =>
	record.attempt === core.spoolAttempts && core.transcript.length === turns;

function markWritten(core: SessionCore): void {
	core.spoolWritten = true;
	core.spoolUnwritten = false;
}

/**
 * One spool write, tried `tries` times. The record is built at each try, so it holds everything
 * captured by then. A failure is logged (`spool_write_failed`: the call id and the error's
 * class, never its message or caller data) and never thrown: the capture stays in the session
 * (`spoolUnwritten`) for the next chance to write. True when a write resolved.
 *
 * ER-1: each try is bounded by the injected timer. A try that does not settle in time is logged
 * (`spool_write_stuck`) and ends the tries (the keeper retries later); if it lands after all and
 * nothing was captured since, the capture counts as written (the line is in the spool; a newer
 * attempt, if any, replaces it at replay).
 */
async function appendRecord(
	core: SessionCore,
	reason: string,
	tries: number,
): Promise<boolean> {
	core.spoolAttempted = true;
	for (let attempt = 1; attempt <= tries; attempt++) {
		const record = buildSpoolRecord(core, core.spoolReason ?? reason);
		const turns = core.transcript.length;
		const work = (async () => core.deps.spool.append(record))();
		try {
			const outcome = await bounded(work, timerOf(core));
			if (outcome.done) {
				markWritten(core);
				return true;
			}
			work.then(
				() => {
					if (isLatest(core, record, turns)) markWritten(core);
				},
				() => undefined,
			);
			core.deps.logger?.warn(
				{ call_id: core.callId, event: "spool_write_stuck", attempt },
				"spool write did not settle in time; the capture is kept in memory",
			);
			break;
		} catch (error) {
			core.deps.logger?.warn(
				{
					call_id: core.callId,
					event: "spool_write_failed",
					error_class: errorClass(error),
					attempt,
				},
				"spool write failed; the capture is kept in memory",
			);
		}
	}
	core.spoolUnwritten = true;
	return false;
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
	await appendRecord(core, reason, 1);
}

/** Task 13c (OP-9): the write at the end of the call, tried a bounded number of times; never throws. */
export async function writeSpoolAtEnd(
	core: SessionCore,
	reason: string,
): Promise<void> {
	if (core.spoolWritten) return;
	await appendRecord(core, reason, END_TRIES);
}

/**
 * Task 13b Part M, Task 13c: a late input added to a call in spool mode is written again with the
 * same spool_id (the replay applies the newest attempt) once a write was started or the call
 * has ended (R13B-9, R13C-4: also when the earlier write failed or is still in flight).
 * Before that, the write that ends the call carries the words.
 */
export async function respoolIfWritten(
	core: SessionCore,
	reason: string,
): Promise<void> {
	if (!core.spoolWritten && !core.spoolAttempted && !core.ended) return;
	await appendRecord(core, reason, core.ended ? END_TRIES : 1);
}

/** Task 15 (OR-4, EC-8): the call ended and its capture has not reached the spool yet. */
export function captureUnwritten(core: SessionCore): boolean {
	return core.ended && core.mode === "spool" && core.spoolUnwritten;
}

/**
 * Task 15 (EC-8): one more try at an unwritten capture (the brain's scheduled retry). ER-6: the
 * database first, through the normal end-of-call path for a spooled call (the spool import, once
 * per spool_id); then the spool. Each bounded by the injected timer (ER-1).
 */
export async function retryCapture(core: SessionCore): Promise<boolean> {
	if (!captureUnwritten(core)) return true;
	if (await captureThroughDatabase(core)) return true;
	return appendRecord(core, SPOOL_RETRY_REASON, 1);
}

/**
 * ER-6: the capture applied to the database as the replay would apply its spool record (one call
 * row, its turns, the unverified details, the callback and urgent work), when the database is
 * back. True when it landed and nothing was captured since. An import still running from an
 * earlier retry is not started again (the spool is tried meanwhile: whichever lands, the replay
 * applies a spool_id once). A failure is expected while the database is down: not logged.
 */
async function captureThroughDatabase(core: SessionCore): Promise<boolean> {
	if (core.captureImport !== undefined) return false;
	const record = buildSpoolRecord(core, core.spoolReason ?? SPOOL_RETRY_REASON);
	const turns = core.transcript.length;
	// Wrapped: a database that is down may throw before returning a promise.
	const work = (async () => applyRecord(core.services, record))().then(() => {
		if (isLatest(core, record, turns)) markWritten(core);
	});
	core.captureImport = work;
	work
		.then(
			() => undefined,
			() => undefined,
		)
		.finally(() => {
			if (core.captureImport === work) core.captureImport = undefined;
		});
	try {
		const outcome = await bounded(work, timerOf(core));
		return outcome.done && !captureUnwritten(core);
	} catch {
		return false;
	}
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
