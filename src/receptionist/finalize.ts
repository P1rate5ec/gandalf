import { z } from "zod";
import type { SpoolRecord } from "../adapters/spool/port.js";
import { PREFERRED_CONTACT_METHODS } from "../domain/contact/index.js";
import { redactCardNumbers } from "../domain/safety/index.js";
import type { CallEndReason } from "../domain/shared/enums.js";
import { callerIdOrNull } from "../services/caller_id.js";
import { endCall, getCallDetail } from "../services/calls.js";
import {
	type CallerDetailsInput,
	saveUnverifiedCallerDetails,
} from "../services/contacts.js";
import { upsertTaskForCall } from "../services/intake.js";
import type { SessionCore } from "./session_core.js";
import type { CallSummary } from "./types.js";

const proposedDetailsSchema = z.strictObject({
	full_name: z.string().optional(),
	phone_e164: z.string().optional(),
	phone_raw: z.string().optional(),
	email: z.string().optional(),
	address: z.string().optional(),
	preferred_contact_method: z.enum(PREFERRED_CONTACT_METHODS).optional(),
});

interface CallRecords {
	contact_id: string | null;
	is_urgent: boolean;
	lead_ids: string[];
	appointment_ids: string[];
	task_ids: string[];
	product_request_ids: string[];
}

function definedOnly(
	details: z.infer<typeof proposedDetailsSchema>,
): CallerDetailsInput {
	return Object.fromEntries(
		Object.entries(details).filter(([, value]) => value !== undefined),
	) as CallerDetailsInput;
}

const REVIEW_BODY = {
	proposed:
		"The call ended before the caller confirmed the details read back. They are stored flagged unverified; confirm them with the caller.",
	failed:
		"The caller confirmed these details on the call, but saving them did not go through. Details were stored unverified. Confirm them with the caller.",
} as const;

/**
 * A read-back the caller never confirmed, or confirmed but whose save failed (H4, J1),
 * is kept flagged unverified (R-06): never lost, never verified. Only the NEWEST
 * save_caller_details action counts (created_at, then id; never wall-clock alone), and
 * nothing is kept when it is confirmed. Returns its status when details were kept.
 */
async function persistProposedDetails(
	core: SessionCore,
): Promise<keyof typeof REVIEW_BODY | null> {
	const detail = await getCallDetail(core.services, core.callId);
	if (!detail.ok) return null;
	const newest = detail.value.pending_actions
		.filter(
			(a) =>
				a.toolName === "save_caller_details" &&
				(a.status === "proposed" ||
					a.status === "confirmed" ||
					a.status === "failed"),
		)
		.sort(
			(x, y) =>
				x.createdAt.getTime() - y.createdAt.getTime() ||
				(x.id < y.id ? -1 : x.id > y.id ? 1 : 0),
		)
		.at(-1);
	if (newest === undefined || newest.status === "confirmed") return null;
	const status = newest.status === "failed" ? "failed" : "proposed";
	const parsed = proposedDetailsSchema.safeParse(newest.payload);
	if (!parsed.success) {
		await core.audit("unverified_details_unparsable", {
			action_id: newest.id,
		});
		return status;
	}
	await saveUnverifiedCallerDetails(
		core.services,
		core.callId,
		definedOnly(parsed.data),
	);
	return status;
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

/** Deterministic summary: counts and ids, no model, no caller words. */
export function summaryText(core: SessionCore, records: CallRecords): string {
	const callerTurns = core.transcript.filter((t) => t.role === "caller").length;
	return [
		`Caller turns: ${callerTurns}.`,
		`Leads: ${records.lead_ids.length}.`,
		`Appointments: ${records.appointment_ids.length}.`,
		`Tasks: ${records.task_ids.length}.`,
		`Product requests: ${records.product_request_ids.length}.`,
		`Urgent: ${records.is_urgent ? "yes" : "no"}.`,
		`Mode at end: ${core.mode}${core.llmFailureKind !== undefined ? ` (model failure: ${core.llmFailureKind})` : ""}.`,
	].join(" ");
}

/** End of call with a working database (R-03, R-06, J). */
export async function finalizeWithDatabase(
	core: SessionCore,
	reason: CallEndReason,
): Promise<CallSummary> {
	const unverified = await persistProposedDetails(core);
	if (unverified !== null) {
		// R-06: always raised, whether or not a lead exists; one per call (upsert by kind).
		await upsertTaskForCall(core.services, core.callId, {
			kind: "review_unverified",
			title: "Review unconfirmed caller details",
			// Never overwrite a possible-duplicate review task of the same kind.
			match: "kind_and_title",
			body: REVIEW_BODY[unverified],
			actor: "system",
		});
	}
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
	return {
		spool_id: core.services.ids.uuid(),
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
	};
}

/** Appends at most one spool record per call, with `core.spoolReason` when one was set. */
export async function writeSpoolOnce(
	core: SessionCore,
	reason: string,
): Promise<void> {
	if (core.spoolWritten) return;
	await core.deps.spool.append(
		buildSpoolRecord(core, core.spoolReason ?? reason),
	);
	core.spoolWritten = true;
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
