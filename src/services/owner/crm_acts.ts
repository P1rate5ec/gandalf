import { and, eq, isNull } from "drizzle-orm";
import {
	appointments,
	contacts,
	outboundMessages,
	tasks,
} from "../../db/schema.js";
import {
	canTransitionAppointment,
	canTransitionTask,
} from "../../domain/lead/index.js";
import type { TaskKind } from "../../domain/shared/enums.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import { recordAudit } from "../audit.js";
import {
	checkSlot,
	isSlotTakenError,
	type SlotError,
	schedulingRules,
} from "../booking.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";
import { upsertTaskForCall } from "../tasks.js";
import { refreshVisitMessages } from "../visit_messages.js";
import { styleOwnDraft } from "./style.js";

/*
 * OWNER ONLY. What the owner agent may change in the CRM. The public booking services are
 * bound to a call and a caller's own line, so these are the owner's versions over the same
 * parts: the same slot rules (checkSlot), the same exclusion constraint, the same machines.
 * Booking, moving and cancelling run only through an approved call (the registry's gate).
 */

type NotFound = { code: "not_found" };
type BookResult = Result<
	{ appointment_id: string; starts_at: Date; ends_at: Date },
	SlotError | NotFound | { code: "not_open" }
>;

const audit = (
	deps: ServiceDeps,
	action: string,
	entity_type: string,
	entity_id: string,
	data: Record<string, unknown> = {},
) =>
	recordAudit(deps.db, {
		actor_type: "owner",
		action,
		entity_type,
		entity_id,
		data,
		at: deps.clock.now(),
	});

export function createOwnerTask(
	deps: ServiceDeps,
	input: {
		kind: TaskKind;
		title: string;
		body?: string;
		contact_id?: string;
		due_at?: Date;
	},
): Promise<{ task_id: string }> {
	return upsertTaskForCall(deps, null, {
		kind: input.kind,
		title: input.title,
		match: "none",
		actor: "owner",
		...(input.body === undefined ? {} : { body: input.body }),
		...(input.contact_id === undefined ? {} : { contact_id: input.contact_id }),
		...(input.due_at === undefined ? {} : { due_at: input.due_at }),
	});
}

export async function taskKindOf(
	deps: ServiceDeps,
	task_id: string,
): Promise<string | undefined> {
	if (!isUuid(task_id)) return undefined;
	const [row] = await deps.db
		.select({ kind: tasks.kind })
		.from(tasks)
		.where(eq(tasks.id, task_id));
	return row?.kind;
}

/** `urgent_approved` false refuses an urgent task: closing one needs the owner's approval. */
export function completeOwnerTask(
	deps: ServiceDeps,
	task_id: string,
	urgent_approved: boolean,
	/** The version the owner was shown; another version now is `changed` and nothing is done. */
	seen?: { updated_at: Date },
): Promise<
	Result<
		{ task_id: string },
		NotFound | { code: "not_open" | "urgent_needs_approval" | "changed" }
	>
> {
	return inTransaction(deps, async (tx, txDeps) => {
		if (!isUuid(task_id)) return err({ code: "not_found" as const });
		const [row] = await tx
			.select()
			.from(tasks)
			.where(eq(tasks.id, task_id))
			.for("update");
		if (row === undefined) return err({ code: "not_found" as const });
		if (row.kind === "urgent" && !urgent_approved)
			return err({ code: "urgent_needs_approval" as const });
		if (!canTransitionTask(row.status, "done", "owner").ok)
			return err({ code: "not_open" as const });
		if (
			seen !== undefined &&
			row.updatedAt.getTime() !== seen.updated_at.getTime()
		)
			return err({ code: "changed" as const });
		await tx
			.update(tasks)
			.set({ status: "done", updatedAt: deps.clock.now() })
			.where(eq(tasks.id, task_id));
		await audit(txDeps, "task_completed", "task", task_id, { kind: row.kind });
		return ok({ task_id });
	});
}

async function liveContact(deps: ServiceDeps, id: string) {
	if (!isUuid(id)) return undefined;
	const [row] = await deps.db
		.select({
			id: contacts.id,
			phone: contacts.phoneE164,
			email: contacts.email,
		})
		.from(contacts)
		.where(and(eq(contacts.id, id), isNull(contacts.deletedAt)));
	return row;
}

async function slotTaken(
	deps: ServiceDeps,
	work: () => Promise<BookResult>,
): Promise<BookResult> {
	try {
		return await work();
	} catch (error) {
		if (!isSlotTakenError(error)) throw error;
		await audit(deps, "booking_slot_taken", "appointment", "none", {
			detected_by: "exclusion_constraint",
		});
		return err({ code: "slot_taken" });
	}
}

export function ownerBook(
	deps: ServiceDeps,
	input: { contact_id: string; starts_at: Date; purpose: string },
): Promise<BookResult> {
	return slotTaken(deps, () =>
		inTransaction(deps, async (tx, txDeps) => {
			const rules = schedulingRules(deps.config);
			if (!rules.ok)
				return err({
					code: "scheduling_disabled" as const,
					reason: rules.error.reason,
				});
			if ((await liveContact(txDeps, input.contact_id)) === undefined)
				return err({ code: "not_found" as const });
			const slot = await checkSlot(txDeps, input.starts_at);
			if (!slot.ok) return slot;
			const now = deps.clock.now();
			const appointment_id = txDeps.ids.uuid();
			await tx.insert(appointments).values({
				id: appointment_id,
				contactId: input.contact_id,
				resourceId: rules.value.resource_id,
				startsAt: slot.value.starts_at,
				endsAt: slot.value.ends_at,
				purpose: input.purpose.slice(0, 300),
				createdAt: now,
				updatedAt: now,
			});
			await audit(txDeps, "appointment_booked", "appointment", appointment_id);
			return ok({ appointment_id, ...slot.value });
		}),
	);
}

export function ownerMove(
	deps: ServiceDeps,
	input: { appointment_id: string; new_starts_at: Date },
): Promise<BookResult> {
	return slotTaken(deps, () =>
		inTransaction(deps, async (tx, txDeps) => {
			if (!isUuid(input.appointment_id))
				return err({ code: "not_found" as const });
			const [old] = await tx
				.select()
				.from(appointments)
				.where(eq(appointments.id, input.appointment_id))
				.for("update");
			if (old === undefined) return err({ code: "not_found" as const });
			if (!canTransitionAppointment(old.status, "cancelled", "owner").ok)
				return err({ code: "not_open" as const });
			const slot = await checkSlot(txDeps, input.new_starts_at, old.id);
			if (!slot.ok) return slot;
			const now = deps.clock.now();
			// Free the old slot first; a failed insert rolls both back.
			await tx
				.update(appointments)
				.set({ status: "cancelled", updatedAt: now })
				.where(eq(appointments.id, old.id));
			const appointment_id = txDeps.ids.uuid();
			await tx.insert(appointments).values({
				id: appointment_id,
				contactId: old.contactId,
				leadId: old.leadId,
				resourceId: old.resourceId,
				startsAt: slot.value.starts_at,
				endsAt: slot.value.ends_at,
				purpose: old.purpose,
				// Kept when the visit moves: what the customer was given goes on working.
				visitNumber: old.visitNumber,
				rescheduledFromId: old.id,
				createdAt: now,
				updatedAt: now,
			});
			await refreshVisitMessages(txDeps, {
				old: { id: old.id, starts_at: old.startsAt, ends_at: old.endsAt },
				moved_to: {
					...slot.value,
					id: appointment_id,
					visit_number: old.visitNumber,
				},
				actor: "owner",
			});
			await audit(
				txDeps,
				"appointment_rescheduled",
				"appointment",
				appointment_id,
				{
					from_appointment_id: old.id,
				},
			);
			return ok({ appointment_id, ...slot.value });
		}),
	);
}

export function ownerCancel(
	deps: ServiceDeps,
	appointment_id: string,
): Promise<
	Result<{ appointment_id: string }, NotFound | { code: "not_open" }>
> {
	return inTransaction(deps, async (tx, txDeps) => {
		if (!isUuid(appointment_id)) return err({ code: "not_found" as const });
		const [old] = await tx
			.select()
			.from(appointments)
			.where(eq(appointments.id, appointment_id))
			.for("update");
		if (old === undefined) return err({ code: "not_found" as const });
		if (!canTransitionAppointment(old.status, "cancelled", "owner").ok)
			return err({ code: "not_open" as const });
		await tx
			.update(appointments)
			.set({ status: "cancelled", updatedAt: deps.clock.now() })
			.where(eq(appointments.id, appointment_id));
		await refreshVisitMessages(txDeps, {
			old: { id: old.id, starts_at: old.startsAt, ends_at: old.endsAt },
			actor: "owner",
		});
		await audit(txDeps, "appointment_cancelled", "appointment", appointment_id);
		return ok({ appointment_id });
	});
}

/** A draft in the approval queue (`pending_approval`). Nothing is sent, here or anywhere. */
export async function draftMessage(
	deps: ServiceDeps,
	input: {
		contact_id: string;
		channel: "sms" | "email";
		body: string;
		idempotency_key: string;
		/** false: his words exactly as typed. Otherwise his writing style is put on (D-155). */
		style?: boolean;
	},
): Promise<
	Result<
		{ message_id: string; body: string },
		NotFound | { code: "no_address" }
	>
> {
	const contact = await liveContact(deps, input.contact_id);
	if (contact === undefined) return err({ code: "not_found" });
	const address = input.channel === "sms" ? contact.phone : contact.email;
	if (address === null) return err({ code: "no_address" });
	const words =
		input.style === false
			? input.body
			: await styleOwnDraft(deps, {
					body: input.body,
					channel: input.channel,
					contact_id: contact.id,
				});
	const key = `owner:${input.idempotency_key}`;
	const id = deps.ids.uuid();
	await deps.db
		.insert(outboundMessages)
		.values({
			id,
			contactId: contact.id,
			channel: input.channel,
			toAddress: address,
			template: "owner_draft",
			body: words.slice(0, 4000),
			status: "pending_approval",
			idempotencyKey: key,
			createdAt: deps.clock.now(),
		})
		.onConflictDoNothing({ target: outboundMessages.idempotencyKey });
	const [row] = await deps.db
		.select({ id: outboundMessages.id, body: outboundMessages.body })
		.from(outboundMessages)
		.where(eq(outboundMessages.idempotencyKey, key));
	await audit(deps, "message_drafted", "outbound_message", row?.id ?? id, {
		channel: input.channel,
	});
	return ok({
		message_id: row?.id ?? id,
		body: row?.body ?? words.slice(0, 4000),
	});
}
