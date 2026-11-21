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
 * The KEPT change services of existing appointments, moved unchanged out of
 * `appointment_changes.ts` (review T3-9). `rescheduleAppointment` and `cancelAppointment` are kept
 * for the phase that reaches them again (Q-W3-18). No call reaches them: the import-boundary rule
 * `public-no-kept-change-services` refuses any chain of imports to this module from a public root
 * (receptionist, tools/public and the registry they import, http/brain, simulator, a command that
 * imports one of them). With the setting always `owner_task_only` once loaded, their
 * direct-change branch is unreachable as well. Their caller-ID ownership check
 * (`callerOwnsContact`) is therefore reachable from no call.
 */

/**
 * Self-service matching rule (R-06/R-16 identity binding, C-1) of the KEPT change services: an
 * appointment is the caller's own only when it belongs to a live contact whose phone_e164 equals
 * the call's stored, valid E.164 caller ID, whose phone_ownership is 'caller_id' and whose phone
 * was confirmed. Since wave 3 task 3a no call reaches it (see the header).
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
