import {
	type AppointmentType,
	formatSlotForSpeech,
	type Interval,
	OWNER_APPOINTMENT,
} from "../domain/scheduling/index.js";
import { err, ok, type Result } from "../domain/shared/result.js";
import { recordAudit } from "./audit.js";
import { checkSlot, type SlotError } from "./booking.js";
import { inTransaction, type ServiceDeps } from "./deps.js";
import { upsertTaskForCall } from "./tasks.js";

export interface AppointmentRequestInput {
	call_id: string;
	contact_id: string;
	type: AppointmentType;
	starts_at: Date;
	purpose: string;
}

/**
 * A `draft` appointment: the caller's chosen time becomes one task for the team. The time is
 * checked against the rules and the calendar once more, but nothing is booked or reserved.
 */
export async function requestAppointment(
	deps: ServiceDeps,
	input: AppointmentRequestInput,
): Promise<Result<Interval, SlotError>> {
	return inTransaction(deps, async (tx, txDeps) => {
		const slot = await checkSlot(
			txDeps,
			input.starts_at,
			undefined,
			input.type,
		);
		if (!slot.ok) return err(slot.error);
		const now = deps.clock.now();
		const name = OWNER_APPOINTMENT[input.type];
		const label = formatSlotForSpeech(
			slot.value,
			deps.config.locale.timezone ?? "UTC",
			now,
		);
		const task = await upsertTaskForCall(txDeps, input.call_id, {
			kind: "follow_up",
			title: `Appointment request: ${name.toLowerCase()}, ${label}`,
			body: [
				`The caller asked for this time (${slot.value.starts_at.toISOString()}).`,
				`What for, in the caller's words: ${input.purpose}`,
				"Nothing was booked. Confirm the time with the caller.",
			].join("\n"),
			contact_id: input.contact_id,
			match: "kind_and_title",
		});
		await recordAudit(tx, {
			actor_type: "receptionist",
			action: "appointment_requested",
			entity_type: "task",
			entity_id: task.task_id,
			call_id: input.call_id,
			data: { type: input.type },
			at: now,
		});
		return ok(slot.value);
	});
}
