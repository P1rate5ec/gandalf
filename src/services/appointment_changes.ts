import { and, eq, gt, sql } from "drizzle-orm";
import { appointments, auditEvents } from "../db/schema.js";
import { canTransitionAppointment } from "../domain/lead/index.js";
import { err, ok, type Result } from "../domain/shared/result.js";
import { recordAudit } from "./audit.js";
import { checkSlot, isSlotTakenError, type SlotError } from "./booking.js";
import {
	type DbOrTx,
	inTransaction,
	isUuid,
	type ServiceDeps,
	ServiceError,
} from "./deps.js";
import { upsertTaskForCall } from "./intake.js";
import { refreshVisitMessages } from "./visit_messages.js";
import { normalizeVisitNumber } from "./visit_number.js";

/*
 * Moving and cancelling an appointment on a call (Bobby's ruling, 2026-11-24). Ownership is
 * the call that booked the visit, or the visit number given at booking; a caller ID proves
 * nothing (D-081). A foreign id, a missing id and a malformed id all look the same.
 */

/** How the caller owns the visit. Checked again under the lock when the change is made. */
export type VisitProof =
	| { kind: "this_call" }
	| { kind: "visit_number"; visit_number: string };

function ownedCondition(
	appointment_id: string,
	call_id: string,
	proof: VisitProof,
	now: Date,
) {
	const number =
		proof.kind === "visit_number"
			? normalizeVisitNumber(proof.visit_number)
			: undefined;
	if (proof.kind === "visit_number" && number === undefined) return undefined;
	return and(
		eq(appointments.id, appointment_id),
		eq(appointments.status, "booked"),
		gt(appointments.startsAt, now),
		number === undefined
			? eq(appointments.createdByCallId, call_id)
			: eq(appointments.visitNumber, number),
	);
}

type OwnedRow = typeof appointments.$inferSelect;

async function loadOwned(
	tx: DbOrTx,
	input: { appointment_id: string; call_id: string; proof: VisitProof },
	now: Date,
): Promise<OwnedRow | undefined> {
	if (!isUuid(input.appointment_id)) return undefined;
	const condition = ownedCondition(
		input.appointment_id,
		input.call_id,
		input.proof,
		now,
	);
	if (condition === undefined) return undefined;
	const [row] = await tx
		.select()
		.from(appointments)
		.where(condition)
		.for("update");
	return row;
}

/**
 * P6b-1: this call itself cancelled the visit (its `appointment_cancelled` audit row): the one
 * with this id, the one with this visit number, or, with neither, any visit. Only this call's
 * own record counts, so on another call a cancelled number still answers like a wrong one.
 */
export async function cancelledOnCall(
	deps: ServiceDeps,
	input: { call_id: string; appointment_id?: string; visit_number?: string },
): Promise<boolean> {
	if (!isUuid(input.call_id)) return false;
	if (input.appointment_id !== undefined && !isUuid(input.appointment_id))
		return false;
	const number =
		input.visit_number === undefined
			? undefined
			: normalizeVisitNumber(input.visit_number);
	if (input.visit_number !== undefined && number === undefined) return false;
	const [row] = await deps.db
		.select({ id: appointments.id })
		.from(auditEvents)
		.innerJoin(
			appointments,
			eq(auditEvents.entityId, sql`${appointments.id}::text`),
		)
		.where(
			and(
				eq(auditEvents.action, "appointment_cancelled"),
				eq(auditEvents.callId, input.call_id),
				eq(appointments.status, "cancelled"),
				...(input.appointment_id === undefined
					? []
					: [eq(appointments.id, input.appointment_id)]),
				...(number === undefined ? [] : [eq(appointments.visitNumber, number)]),
			),
		)
		.limit(1);
	return row !== undefined;
}

/**
 * P6b-1: the live visit this call moved, by a reschedule, to `starts_at`: either `appointment_id`
 * itself (already there) or the visit that replaced it. Undefined when this call made no such move.
 */
export async function movedHereOnCall(
	deps: ServiceDeps,
	input: { call_id: string; appointment_id: string; starts_at: Date },
): Promise<
	{ appointment_id: string; starts_at: Date; ends_at: Date } | undefined
> {
	if (!isUuid(input.call_id) || !isUuid(input.appointment_id)) return undefined;
	const [row] = await deps.db
		.select({
			appointment_id: appointments.id,
			starts_at: appointments.startsAt,
			ends_at: appointments.endsAt,
		})
		.from(appointments)
		.innerJoin(
			auditEvents,
			and(
				eq(auditEvents.entityId, sql`${appointments.id}::text`),
				eq(auditEvents.action, "appointment_rescheduled"),
				eq(auditEvents.callId, input.call_id),
			),
		)
		.where(
			and(
				eq(appointments.status, "booked"),
				eq(appointments.createdByCallId, input.call_id),
				eq(appointments.startsAt, input.starts_at),
				sql`(${appointments.id} = ${input.appointment_id} or ${appointments.rescheduledFromId} = ${input.appointment_id})`,
			),
		)
		.limit(1);
	return row;
}

const NOT_YOURS = { code: "not_your_appointment" } as const;
export type ChangeError = typeof NOT_YOURS | SlotError;

async function changeNotice(
	deps: ServiceDeps,
	call_id: string,
	contact_id: string,
	title: string,
): Promise<void> {
	await upsertTaskForCall(deps, call_id, {
		kind: "appointment_change_notice",
		title,
		contact_id,
		match: "none",
	});
}

export async function rescheduleAppointment(
	deps: ServiceDeps,
	input: {
		call_id: string;
		appointment_id: string;
		proof: VisitProof;
		new_starts_at: Date;
	},
): Promise<
	Result<
		| {
				status: "rescheduled";
				appointment_id: string;
				starts_at: Date;
				ends_at: Date;
		  }
		| {
				status: "already_rescheduled";
				appointment_id: string;
				starts_at: Date;
				ends_at: Date;
		  }
		| { status: "owner_will_handle" },
		ChangeError
	>
> {
	const now = deps.clock.now();
	try {
		return await inTransaction(deps, async (tx, txDeps) => {
			const old = await loadOwned(tx, input, now);
			if (old === undefined) {
				// P6b-1: a repeat of the move this call already made (the row lock above waited for it).
				const moved = await movedHereOnCall(txDeps, {
					call_id: input.call_id,
					appointment_id: input.appointment_id,
					starts_at: input.new_starts_at,
				});
				return moved === undefined
					? err(NOT_YOURS)
					: ok({ status: "already_rescheduled" as const, ...moved });
			}
			if (deps.config.scheduling.self_service_changes === "owner_task_only") {
				await changeNotice(
					txDeps,
					input.call_id,
					old.contactId,
					"Caller asked to reschedule an appointment",
				);
				await audit(
					txDeps,
					input.call_id,
					"appointment_change_requested",
					old.id,
					{ change: "reschedule" },
				);
				return ok({ status: "owner_will_handle" as const });
			}
			const slot = await checkSlot(txDeps, input.new_starts_at, old.id);
			if (!slot.ok) return slot;
			const transition = canTransitionAppointment(
				"booked",
				"cancelled",
				"receptionist",
			);
			if (!transition.ok)
				throw new ServiceError(
					"rescheduleAppointment",
					transition.error.message,
				);
			// Free the old slot first so an overlapping move is possible; a failed insert rolls both back.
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
				status: "booked",
				purpose: old.purpose,
				visitNumber: old.visitNumber,
				rescheduledFromId: old.id,
				createdByCallId: input.call_id,
				createdAt: now,
				updatedAt: now,
			});
			await changeNotice(
				txDeps,
				input.call_id,
				old.contactId,
				"Appointment rescheduled by caller",
			);
			await refreshVisitMessages(txDeps, {
				old: { id: old.id, starts_at: old.startsAt, ends_at: old.endsAt },
				moved_to: {
					...slot.value,
					id: appointment_id,
					visit_number: old.visitNumber,
				},
				actor: "receptionist",
			});
			await audit(
				txDeps,
				input.call_id,
				"appointment_rescheduled",
				appointment_id,
				{ from_appointment_id: old.id },
			);
			return ok({
				status: "rescheduled" as const,
				appointment_id,
				starts_at: slot.value.starts_at,
				ends_at: slot.value.ends_at,
			});
		});
	} catch (error) {
		if (!isSlotTakenError(error)) throw error;
		await audit(deps, input.call_id, "booking_slot_taken", undefined, {
			detected_by: "exclusion_constraint",
		});
		return err({ code: "slot_taken" });
	}
}

export async function cancelAppointment(
	deps: ServiceDeps,
	input: { call_id: string; appointment_id: string; proof: VisitProof },
): Promise<
	Result<
		{ status: "cancelled" | "already_cancelled" | "owner_will_handle" },
		typeof NOT_YOURS
	>
> {
	const now = deps.clock.now();
	return inTransaction(deps, async (tx, txDeps) => {
		const old = await loadOwned(tx, input, now);
		if (old === undefined)
			// P6b-1: a repeat of the cancel this call already made (the row lock above waited for it).
			return (await cancelledOnCall(txDeps, {
				call_id: input.call_id,
				appointment_id: input.appointment_id,
			}))
				? ok({ status: "already_cancelled" as const })
				: err(NOT_YOURS);
		if (deps.config.scheduling.self_service_changes === "owner_task_only") {
			await changeNotice(
				txDeps,
				input.call_id,
				old.contactId,
				"Caller asked to cancel an appointment",
			);
			await audit(
				txDeps,
				input.call_id,
				"appointment_change_requested",
				old.id,
				{ change: "cancel" },
			);
			return ok({ status: "owner_will_handle" as const });
		}
		const transition = canTransitionAppointment(
			"booked",
			"cancelled",
			"receptionist",
		);
		if (!transition.ok)
			throw new ServiceError("cancelAppointment", transition.error.message);
		await tx
			.update(appointments)
			.set({ status: "cancelled", updatedAt: now })
			.where(eq(appointments.id, old.id));
		await changeNotice(
			txDeps,
			input.call_id,
			old.contactId,
			"Appointment cancelled by caller",
		);
		await refreshVisitMessages(txDeps, {
			old: { id: old.id, starts_at: old.startsAt, ends_at: old.endsAt },
			actor: "receptionist",
		});
		await audit(txDeps, input.call_id, "appointment_cancelled", old.id, {});
		return ok({ status: "cancelled" as const });
	});
}

async function audit(
	deps: ServiceDeps,
	call_id: string,
	action: string,
	appointment_id: string | undefined,
	data: Record<string, unknown>,
): Promise<void> {
	await recordAudit(deps.db, {
		actor_type: "receptionist",
		action,
		...(appointment_id !== undefined
			? { entity_type: "appointment", entity_id: appointment_id }
			: {}),
		call_id,
		data,
		at: deps.clock.now(),
	});
}
