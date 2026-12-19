import { and, eq } from "drizzle-orm";
import { calls, contacts, leads, tasks } from "../db/schema.js";
import {
	type Actor,
	type InquiryError,
	type MissingLeadField,
	qualifyConstructionLead,
} from "../domain/lead/index.js";
import type { LeadKind, LeadStatus } from "../domain/shared/enums.js";
import { ok, type Result } from "../domain/shared/result.js";
import {
	WEB_CHAT_PROVIDER,
	WEB_FORM_PROVIDERS,
} from "../domain/shared/web_forms.js";
import { recordAudit } from "./audit.js";
import { inTransaction, lockCall, type ServiceDeps, type Tx } from "./deps.js";
import { advanceLeadInTx } from "./lead_status.js";
import { clipText as clip, upsertTaskForCall } from "./tasks.js";

// Existing importers reach these through intake.ts.
export {
	type Advanced,
	type AdvanceError,
	advanceLead,
} from "./lead_status.js";
export {
	PRIORITY_HIGH,
	PRIORITY_NORMAL,
	type TaskInput,
	upsertTaskForCall,
} from "./tasks.js";

export interface LeadInput {
	kind: LeadKind;
	job_type?: string;
	location_text?: string;
	timing_text?: string;
	budget_text?: string;
	details?: string;
	wants_estimate?: boolean;
}

export interface LeadUpsertResult {
	lead_id: string;
	created: boolean;
	status: LeadStatus;
	missing: MissingLeadField[];
	is_verified: boolean;
	estimate_task_id?: string;
}

type ContactRow = typeof contacts.$inferSelect;

/** A contact is verified when its name and at least one way to reach it were confirmed. */
export function isContactVerified(contact: ContactRow | undefined): boolean {
	if (contact === undefined || contact.deletedAt !== null) return false;
	return (
		contact.nameVerifiedAt !== null &&
		((contact.phoneVerifiedAt !== null && contact.phoneE164 !== null) ||
			(contact.emailVerifiedAt !== null && contact.email !== null))
	);
}

async function callContact(
	tx: Tx,
	contact_id: string | null,
): Promise<ContactRow | undefined> {
	if (contact_id === null) return undefined;
	const [row] = await tx
		.select()
		.from(contacts)
		.where(eq(contacts.id, contact_id));
	return row;
}

/**
 * One lead per (call, kind); a repeat updates the provided fields (R-17). A field the
 * submission omits (or leaves blank) keeps its stored value. For a construction lead,
 * validity, `missing` and qualification are decided from the merged STORED lead, never
 * from this submission alone (D-026): a later submission without job_type, location or
 * timing is accepted when the stored lead has it, and never reports it missing.
 */
export async function upsertLeadForCall(
	deps: ServiceDeps,
	call_id: string,
	input: LeadInput,
	actor: Actor = "receptionist",
): Promise<Result<LeadUpsertResult, InquiryError>> {
	const fields = {
		job_type: clip(input.job_type),
		location_text: clip(input.location_text),
		timing_text: clip(input.timing_text),
		budget_text: clip(input.budget_text),
		details: clip(input.details),
	};
	const now = deps.clock.now();
	return inTransaction(deps, async (tx, txDeps) => {
		const call = await lockCall(tx, call_id);
		const contact = await callContact(tx, call.contact_id);
		const isVerified = isContactVerified(contact);
		const [existing] = await tx
			.select()
			.from(leads)
			.where(and(eq(leads.callId, call_id), eq(leads.kind, input.kind)));
		const stored = (value: string | null | undefined) => value ?? undefined;
		const jobType = fields.job_type ?? stored(existing?.jobType);
		let missing: MissingLeadField[] = [];
		if (input.kind === "construction") {
			const qualified = qualifyConstructionLead({
				job_type: jobType,
				location_text: fields.location_text ?? stored(existing?.locationText),
				timing_text: fields.timing_text ?? stored(existing?.timingText),
				budget_text: fields.budget_text ?? stored(existing?.budgetText),
				details: fields.details ?? stored(existing?.details),
			});
			if (!qualified.ok) return qualified;
			missing = qualified.value.missing;
		}
		const values = {
			...(fields.job_type !== undefined ? { jobType: fields.job_type } : {}),
			...(fields.location_text !== undefined
				? { locationText: fields.location_text }
				: {}),
			...(fields.timing_text !== undefined
				? { timingText: fields.timing_text }
				: {}),
			...(fields.budget_text !== undefined
				? { budgetText: fields.budget_text }
				: {}),
			...(fields.details !== undefined ? { details: fields.details } : {}),
		};
		let lead_id: string;
		let status: LeadStatus;
		if (existing === undefined) {
			lead_id = txDeps.ids.uuid();
			status = "new";
			// D-187: where it came from, by the call's own provider (code, not the model).
			const [via] = await tx
				.select({ provider: calls.provider })
				.from(calls)
				.where(eq(calls.id, call_id));
			await tx.insert(leads).values({
				id: lead_id,
				callId: call_id,
				source:
					via?.provider === WEB_CHAT_PROVIDER ||
					(WEB_FORM_PROVIDERS as readonly string[]).includes(
						via?.provider ?? "",
					)
						? "website"
						: "phone",
				contactId: call.contact_id,
				kind: input.kind,
				status,
				isVerified,
				createdAt: now,
				updatedAt: now,
				...values,
			});
		} else {
			lead_id = existing.id;
			status = existing.status;
			await tx
				.update(leads)
				.set({
					...values,
					contactId: call.contact_id,
					isVerified,
					updatedAt: now,
				})
				.where(eq(leads.id, lead_id));
		}
		if (
			input.kind === "construction" &&
			missing.length === 0 &&
			(status === "new" || status === "contacted")
		) {
			const moved = await advanceLeadInTx(
				tx,
				txDeps,
				lead_id,
				"qualified",
				actor,
			);
			if (moved.ok) status = "qualified";
		}
		await recordAudit(tx, {
			actor_type: actor,
			action: existing === undefined ? "lead_created" : "lead_updated",
			entity_type: "lead",
			entity_id: lead_id,
			call_id,
			data: { kind: input.kind, status, fields: Object.keys(values) },
			at: now,
		});
		let estimate_task_id: string | undefined;
		if (input.wants_estimate === true) {
			const task = await upsertTaskForCall(txDeps, call_id, {
				kind: "estimate_request",
				title: `Estimate requested${jobType ? `: ${jobType}` : ""}`,
				lead_id,
			});
			estimate_task_id = task.task_id;
		}
		const out: LeadUpsertResult = {
			lead_id,
			created: existing === undefined,
			status,
			missing,
			is_verified: isVerified,
		};
		if (estimate_task_id !== undefined) out.estimate_task_id = estimate_task_id;
		return ok(out);
	});
}

export async function findLeadForCall(
	deps: ServiceDeps,
	call_id: string,
	kind: LeadKind,
): Promise<{ id: string; status: LeadStatus } | undefined> {
	const [row] = await deps.db
		.select({ id: leads.id, status: leads.status })
		.from(leads)
		.where(and(eq(leads.callId, call_id), eq(leads.kind, kind)));
	return row;
}

/** After a call's contact changes: link its leads and tasks and recompute lead verification. */
export async function refreshCallLinks(tx: Tx, call_id: string): Promise<void> {
	const [call] = await tx
		.select({ contactId: calls.contactId })
		.from(calls)
		.where(eq(calls.id, call_id));
	const contactId = call?.contactId ?? null;
	if (contactId === null) return;
	const contact = await callContact(tx, contactId);
	await tx
		.update(leads)
		.set({ contactId, isVerified: isContactVerified(contact) })
		.where(eq(leads.callId, call_id));
	await tx.update(tasks).set({ contactId }).where(eq(tasks.callId, call_id));
}
