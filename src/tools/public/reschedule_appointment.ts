import { z } from "zod";
import { rescheduleAppointment } from "../../services/appointment_changes.js";
import { checkSlot } from "../../services/booking.js";
import { VISIT_REQUEST_TITLE } from "../../services/unproven_visit.js";
import { defineTool } from "../registry.js";
import {
	CONFIRM_RULE,
	describe,
	isoInstant,
	proposeAction,
	slotLabel,
} from "./common.js";
import {
	OWNER_WILL_HANDLE,
	proofSchema,
	provenVisit,
	slotProblem,
	VISIT_GONE,
	visitNumberArg,
} from "./visit.js";

const args = z.strictObject({
	new_starts_at: isoInstant.describe(
		"The starts_at of a slot from find_appointment_slots, unchanged.",
	),
	visit_number: visitNumberArg,
});
const payload = z.strictObject({
	appointment_id: z.string(),
	new_starts_at: isoInstant,
	proof: proofSchema,
});

export const rescheduleAppointmentTool = defineTool({
	name: "reschedule_appointment",
	scope: "public",
	description: describe(
		"Move the caller's upcoming visit to a new open slot: one booked on this call, or the one whose visit number they give. The number they are calling from is not proof.",
		CONFIRM_RULE,
	),
	args,
	tier: 3,
	payload,
	async execute(ctx, input) {
		const owned = await provenVisit(
			ctx,
			input.visit_number,
			VISIT_REQUEST_TITLE.reschedule_appointment,
		);
		if (!owned.ok) return owned.result;
		const slot = await checkSlot(
			ctx.deps,
			new Date(input.new_starts_at),
			owned.visit.id,
		);
		if (!slot.ok) return slotProblem(ctx, slot.error.code);
		return proposeAction(
			ctx,
			"reschedule_appointment",
			{
				appointment_id: owned.visit.id,
				new_starts_at: slot.value.starts_at.toISOString(),
				proof: owned.proof,
			},
			`I'll move your appointment on ${slotLabel(ctx, owned.visit)} to ${slotLabel(ctx, slot.value)}.`,
		);
	},
	async commit(ctx, confirmed) {
		const moved = await rescheduleAppointment(ctx.deps, {
			call_id: ctx.call.call_id,
			appointment_id: confirmed.appointment_id,
			proof: confirmed.proof,
			new_starts_at: new Date(confirmed.new_starts_at),
		});
		if (!moved.ok)
			return moved.error.code === "not_your_appointment"
				? VISIT_GONE
				: slotProblem(ctx, moved.error.code);
		if (moved.value.status === "owner_will_handle") return OWNER_WILL_HANDLE;
		const label = slotLabel(ctx, moved.value);
		return {
			status: "ok",
			// C9: the label carries the confirmed time.
			data: { label },
			speak: `Done. Your appointment is now ${label}. Your visit number stays the same.`,
		};
	},
});
