import { and, eq, gt, isNotNull, isNull } from "drizzle-orm";
import { appointments, contacts } from "../db/schema.js";
import { canTransitionAppointment } from "../domain/lead/index.js";
import { err, ok, type Result } from "../domain/shared/result.js";
import { recordAudit } from "./audit.js";
import { checkSlot, isSlotTakenError, type SlotError } from "./booking.js";
import { callerIdOrNull } from "./caller_id.js";
import {
	type DbOrTx,
	inTransaction,
	isUuid,
	type ServiceDeps,
	ServiceError,
} from "./deps.js";
import { upsertTaskForCall } from "./intake.js";

/*
 * Caller-ID-scoped reads and changes of existing appointments (R-08, T-05).
 * A foreign id, a missing id and a malformed id all look the same.
 */

export interface UpcomingAppointment {
	id: string;
	starts_at: Date;
	ends_at: Date;
}

/**
 * Self-service matching rule (R-06/R-16 identity binding, C-1): an appointment is the
 * caller's own only when it belongs to a live contact whose phone_e164 equals the
 * call's stored, valid E.164 caller ID, whose phone_ownership is 'caller_id' (the
 * number was confirmed on a call FROM that line) and whose phone was confirmed. A
 * number a caller merely stated ('stated', or NULL for rows of unknown provenance)
 * never grants self-service, so pre-registering someone else's number achieves nothing.
 */
function callerOwnsContact(from_e164: string) {
	return and(
		eq(contacts.phoneE164, from_e164),
		eq(contacts.phoneOwnership, "caller_id"),
		isNotNull(contacts.phoneVerifiedAt),
		isNull(contacts.deletedAt),
	);
}

function ownedCondition(appointment_id: string, from_e164: string, now: Date) {
	return and(
		eq(appointments.id, appointment_id),
		eq(appointments.status, "booked"),
		gt(appointments.startsAt, now),
		callerOwnsContact(from_e164),
	);
}

/** Only id and times of the caller's own upcoming appointments, never the purpose (R-08, T-05). */
export async function listUpcomingForCaller(
	deps: ServiceDeps,
	raw_from_e164: string | null,
): Promise<UpcomingAppointment[]> {
	const from_e164 = callerIdOrNull(raw_from_e164);
	if (from_e164 === null) return [];
	const now = deps.clock.now();
	return deps.db
		.select({
			id: appointments.id,
			starts_at: appointments.startsAt,
			ends_at: appointments.endsAt,
		})
		.from(appointments)
		.innerJoin(contacts, eq(contacts.id, appointments.contactId))
		.where(
			and(
				eq(appointments.status, "booked"),
				gt(appointments.startsAt, now),
				callerOwnsContact(from_e164),
			),
		)
		.orderBy(appointments.startsAt)
		.limit(10);
}

type OwnedRow = typeof appointments.$inferSelect;

async function loadOwned(
	db: DbOrTx,
	appointment_id: string,
	from_e164: string | null,
	now: Date,
	lock: boolean,
): Promise<OwnedRow | undefined> {
	const callerId = callerIdOrNull(from_e164);
	if (callerId === null || !isUuid(appointment_id)) return undefined;
	const query = db
		.select({ appointment: appointments })
		.from(appointments)
		.innerJoin(contacts, eq(contacts.id, appointments.contactId))
		.where(ownedCondition(appointment_id, callerId, now));
	const [row] = lock
		? await query.for("update", { of: appointments })
		: await query;
	return row?.appointment;
}

/** True when the caller ID owns this upcoming appointment. Missing and foreign ids look the same. */
export async function isOwnedUpcoming(
	deps: ServiceDeps,
	appointment_id: string,
	from_e164: string | null,
): Promise<UpcomingAppointment | undefined> {
	const row = await loadOwned(
		deps.db,
		appointment_id,
		from_e164,
		deps.clock.now(),
		false,
	);
	return row === undefined
		? undefined
		: {
				id: row.id,
				starts_at: row.startsAt,
				ends_at: row.endsAt,
			};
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
		from_e164: string | null;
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
		| { status: "owner_will_handle" },
		ChangeError
	>
> {
	const now = deps.clock.now();
	try {
		return await inTransaction(deps, async (tx, txDeps) => {
			const old = await loadOwned(
				tx,
				input.appointment_id,
				input.from_e164,
				now,
				true,
			);
			if (old === undefined) return err(NOT_YOURS);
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
	input: { call_id: string; appointment_id: string; from_e164: string | null },
): Promise<
	Result<{ status: "cancelled" | "owner_will_handle" }, typeof NOT_YOURS>
> {
	const now = deps.clock.now();
	return inTransaction(deps, async (tx, txDeps) => {
		const old = await loadOwned(
			tx,
			input.appointment_id,
			input.from_e164,
			now,
			true,
		);
		if (old === undefined) return err(NOT_YOURS);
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
