import { and, eq } from "drizzle-orm";
import { calls, contacts, leads, tasks } from "../db/schema.js";
import {
	type Actor,
	allowedNextLeadStatuses,
	type InquiryError,
	type MissingLeadField,
	qualifyConstructionLead,
	type TransitionError,
} from "../domain/lead/index.js";
import type { LeadKind, LeadStatus, TaskKind } from "../domain/shared/enums.js";
import { err, ok, type Result } from "../domain/shared/result.js";
import { recordAudit } from "./audit.js";
import {
	inTransaction,
	lockCall,
	type ServiceDeps,
	ServiceError,
	type Tx,
} from "./deps.js";

export const PRIORITY_NORMAL = 0;
export const PRIORITY_HIGH = 2;

const MAX_TEXT = 2000;
const clip = (value: string | undefined): string | undefined =>
	value === undefined
		? undefined
		: value.trim().slice(0, MAX_TEXT) || undefined;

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

/** One lead per (call, kind); a repeat updates the provided fields (R-17). */
export async function upsertLeadForCall(
	deps: ServiceDeps,
	call_id: string,
	input: LeadInput,
	actor: Actor = "receptionist",
): Promise<Result<LeadUpsertResult, InquiryError>> {
	let missing: MissingLeadField[] = [];
	const fields = {
		job_type: clip(input.job_type),
		location_text: clip(input.location_text),
		timing_text: clip(input.timing_text),
		budget_text: clip(input.budget_text),
		details: clip(input.details),
	};
	if (input.kind === "construction") {
		const qualified = qualifyConstructionLead(fields);
		if (!qualified.ok) return qualified;
		missing = qualified.value.missing;
	}
	const now = deps.clock.now();
	const result = await inTransaction(deps, async (tx, txDeps) => {
		const call = await lockCall(tx, call_id);
		const contact = await callContact(tx, call.contact_id);
		const isVerified = isContactVerified(contact);
		const [existing] = await tx
			.select()
			.from(leads)
			.where(and(eq(leads.callId, call_id), eq(leads.kind, input.kind)));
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
			await tx.insert(leads).values({
				id: lead_id,
				callId: call_id,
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
				title: `Estimate requested${fields.job_type ? `: ${fields.job_type}` : ""}`,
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
		return out;
	});
	return ok(result);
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

export interface TaskInput {
	kind: TaskKind;
	title: string;
	body?: string;
	priority?: number;
	due_at?: Date;
	lead_id?: string;
	contact_id?: string;
	/** "kind" (default): one per call and kind; "kind_and_title": one per call, kind and title; "none": always new. */
	match?: "kind" | "kind_and_title" | "none";
	actor?: Actor;
}

/** One task per (call, kind) unless told otherwise; a repeat updates title, body and priority. */
export async function upsertTaskForCall(
	deps: ServiceDeps,
	call_id: string | null,
	input: TaskInput,
): Promise<{ task_id: string; created: boolean }> {
	const now = deps.clock.now();
	const match = input.match ?? "kind";
	return inTransaction(deps, async (tx, txDeps) => {
		const call = call_id === null ? null : await lockCall(tx, call_id);
		const title = input.title.slice(0, 300);
		const body = clip(input.body);
		let existing: { id: string } | undefined;
		if (call_id !== null && match !== "none") {
			const conditions = [
				eq(tasks.callId, call_id),
				eq(tasks.kind, input.kind),
			];
			if (match === "kind_and_title") conditions.push(eq(tasks.title, title));
			[existing] = await tx
				.select({ id: tasks.id })
				.from(tasks)
				.where(and(...conditions));
		}
		const contactId = input.contact_id ?? call?.contact_id ?? null;
		if (existing !== undefined) {
			await tx
				.update(tasks)
				.set({
					title,
					...(body !== undefined ? { body } : {}),
					...(input.priority !== undefined ? { priority: input.priority } : {}),
					...(input.due_at !== undefined ? { dueAt: input.due_at } : {}),
					...(input.lead_id !== undefined ? { leadId: input.lead_id } : {}),
					...(contactId !== null ? { contactId } : {}),
					updatedAt: now,
				})
				.where(eq(tasks.id, existing.id));
			return { task_id: existing.id, created: false };
		}
		const task_id = txDeps.ids.uuid();
		await tx.insert(tasks).values({
			id: task_id,
			kind: input.kind,
			title,
			body: body ?? null,
			priority: input.priority ?? PRIORITY_NORMAL,
			dueAt: input.due_at ?? null,
			callId: call_id,
			contactId,
			leadId: input.lead_id ?? null,
			createdAt: now,
			updatedAt: now,
		});
		await recordAudit(tx, {
			actor_type: input.actor ?? "receptionist",
			action: "task_created",
			entity_type: "task",
			entity_id: task_id,
			call_id,
			data: { kind: input.kind },
			at: now,
		});
		return { task_id, created: true };
	});
}

/** Shortest permitted path of lead statuses from `from` to `to` for this actor, or null. */
function pathTo(
	from: LeadStatus,
	to: LeadStatus,
	actor: Actor,
): LeadStatus[] | null {
	const queue: LeadStatus[][] = [[from]];
	const seen = new Set<LeadStatus>([from]);
	while (queue.length > 0) {
		const path = queue.shift() as LeadStatus[];
		const last = path[path.length - 1] as LeadStatus;
		if (last === to) return path;
		for (const next of allowedNextLeadStatuses(last, actor)) {
			if (seen.has(next)) continue;
			seen.add(next);
			queue.push([...path, next]);
		}
	}
	return null;
}

export type AdvanceError = TransitionError & { from: LeadStatus };

async function advanceLeadInTx(
	tx: Tx,
	deps: ServiceDeps,
	lead_id: string,
	to: LeadStatus,
	actor: Actor,
): Promise<
	Result<{ from: LeadStatus; to: LeadStatus; path: LeadStatus[] }, AdvanceError>
> {
	const [lead] = await tx
		.select()
		.from(leads)
		.where(eq(leads.id, lead_id))
		.for("update");
	if (lead === undefined)
		throw new ServiceError("advanceLead", "lead not found");
	const from = lead.status;
	if (from === to) return ok({ from, to, path: [from] });
	const path = pathTo(from, to, actor);
	const now = deps.clock.now();
	if (path === null) {
		await recordAudit(tx, {
			actor_type: actor,
			action: "lead_transition_refused",
			entity_type: "lead",
			entity_id: lead_id,
			call_id: lead.callId,
			data: { from, to },
			at: now,
		});
		return err({
			code: "invalid_transition",
			message: `A lead cannot move from ${from} to ${to}.`,
			from,
		});
	}
	await tx
		.update(leads)
		.set({ status: to, updatedAt: now })
		.where(eq(leads.id, lead_id));
	await recordAudit(tx, {
		actor_type: actor,
		action: "lead_status_changed",
		entity_type: "lead",
		entity_id: lead_id,
		call_id: lead.callId,
		data: { from, to, path },
		at: now,
	});
	return ok({ from, to, path });
}

/** Moves a lead toward `to` along permitted transitions; a refusal is returned, not thrown. */
export function advanceLead(
	deps: ServiceDeps,
	lead_id: string,
	to: LeadStatus,
	actor: Actor,
): Promise<
	Result<{ from: LeadStatus; to: LeadStatus; path: LeadStatus[] }, AdvanceError>
> {
	return inTransaction(deps, (tx, txDeps) =>
		advanceLeadInTx(tx, txDeps, lead_id, to, actor),
	);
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
