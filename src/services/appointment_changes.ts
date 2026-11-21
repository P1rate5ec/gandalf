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
	lockCall,
	type ServiceDeps,
	ServiceError,
	type Tx,
} from "./deps.js";
import { upsertTaskForCall } from "./intake.js";

/*
 * Changes of existing appointments, and the one thing a call may do about them.
 *
 * Wave 3 task 3a (K-01, K-08; supersedes R-08 and T-05 for a call): on a call, a request to
 * cancel, move or list appointments is `recordChangeRequest`: an owner task and one audit row.
 * It reads no appointment and gives the call nothing. The listing read and the ownership read
 * the tools used are deleted with their only callers.
 *
 * `rescheduleAppointment` and `cancelAppointment` are KEPT for the phase that reaches them again
 * (Q-W3-18). No file under src/tools/public or src/receptionist imports them, and with the
 * setting always `owner_task_only` once loaded their direct-change branch is unreachable. Their
 * caller-ID ownership check (`callerOwnsContact`) is therefore reachable from no call.
 */

/** The fixed title of each change request's owner task: one task per call and kind of request. */
const CHANGE_REQUEST_TITLES = {
	cancel: "Caller asked to cancel an appointment",
	reschedule: "Caller asked to reschedule an appointment",
	list: "Caller asked about their appointments",
} as const;

export type ChangeRequest = keyof typeof CHANGE_REQUEST_TITLES;

const CHANGE_REQUEST_TAIL =
	"Nothing was changed or disclosed on the call. What the caller asked for is in the call's transcript.";

/**
 * The first sentence of a change request's task body: what the call's stored caller ID matches
 * by the line rule of `resolveCallContact` (a live contact whose own line it is,
 * `phone_ownership = 'caller_id'`), never a number a contact merely stated. It names the match
 * for the owner only and grants nothing: no verified mark is read, and nothing of it reaches the
 * call. One statement whatever is on record, so the work done is the same (T4-1).
 */
async function callerIdSentence(
	tx: Tx,
	from_e164: string | null,
): Promise<string> {
	const callerId = callerIdOrNull(from_e164);
	if (callerId === null) return "No caller ID.";
	const [line] = await tx
		.select({ id: contacts.id })
		.from(contacts)
		.where(
			and(
				eq(contacts.phoneE164, callerId),
				eq(contacts.phoneOwnership, "caller_id"),
				isNull(contacts.deletedAt),
			),
		)
		.limit(1);
	return line === undefined
		? "Caller ID matches no contact."
		: `Caller ID matches contact ${line.id}.`;
}

/**
 * K-01: a tier-3 request on a call (cancel, reschedule, list) becomes one open owner task of
 * kind `appointment_change_notice` with the request's fixed title (`match: "kind_and_title"`: a
 * repeat of the same request on the call updates it), and one `appointment_change_requested`
 * audit row `{ change }` per request. No appointment is read, changed or named. The task is filed
 * under the call's own linked contact or none (`upsertTaskForCall`), never under the caller-ID
 * match (ruling 10). One transaction, under the call's row lock.
 */
export async function recordChangeRequest(
	deps: ServiceDeps,
	input: { call_id: string; change: ChangeRequest },
): Promise<{ task_id: string }> {
	const title = CHANGE_REQUEST_TITLES[input.change];
	return inTransaction(deps, async (tx, txDeps) => {
		const call = await lockCall(tx, input.call_id);
		const first = await callerIdSentence(tx, call.from_e164);
		const { task_id } = await upsertTaskForCall(txDeps, input.call_id, {
			kind: "appointment_change_notice",
			title,
			body: `${first} ${CHANGE_REQUEST_TAIL} Call: ${input.call_id}.`,
			match: "kind_and_title",
		});
		await recordAudit(tx, {
			actor_type: "receptionist",
			action: "appointment_change_requested",
			entity_type: "task",
			entity_id: task_id,
			call_id: input.call_id,
			data: { change: input.change },
			at: txDeps.clock.now(),
		});
		return { task_id };
	});
}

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
