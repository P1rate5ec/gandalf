import { z } from "zod";
import {
	isOwnedUpcoming,
	rescheduleAppointment,
} from "../../services/appointment_changes.js";
import { checkSlot } from "../../services/booking.js";
import { defineTool, type ToolContext, type ToolResult } from "../registry.js";
import {
	alternatives,
	alternativesSay,
	CONFIRM_RULE,
	describe,
	isoInstant,
	proposeAction,
	slotLabel,
} from "./common.js";

const args = z.strictObject({
	appointment_id: z
		.string()
		.min(1)
		.max(64)
		.describe("An appointment_id from get_my_appointments."),
	new_starts_at: isoInstant.describe(
		"The starts_at of a slot from find_appointment_slots, unchanged.",
	),
});
const payload = z.strictObject({
	appointment_id: z.string(),
	new_starts_at: isoInstant,
});

/** Identical for a foreign id and a missing one, so ids cannot be probed. */
export const NOT_YOURS: ToolResult = {
	status: "refused",
	code: "not_your_appointment",
	data: {
		guidance:
			"Only appointments booked under the number the caller is calling from can be changed. Offer a callback.",
	},
};

export const OWNER_WILL_HANDLE: ToolResult = {
	status: "ok",
	code: "owner_will_handle",
	say: "I've passed your request to the team, and they'll confirm the change with you.",
};

async function slotProblem(
	ctx: ToolContext,
	code: string,
): Promise<ToolResult> {
	if (code === "scheduling_disabled")
		return { status: "unavailable", code: "scheduling_not_configured" };
	const options = await alternatives(ctx);
	return {
		status: "unavailable",
		code: code === "slot_taken" ? "slot_taken" : "slot_not_bookable",
		data: { alternatives: options },
		say: alternativesSay(options),
	};
}

export const rescheduleAppointmentTool = defineTool({
	name: "reschedule_appointment",
	scope: "public",
	description: describe(
		"Move one of the caller's own upcoming appointments (from get_my_appointments) to a new open slot.",
		CONFIRM_RULE,
	),
	args,
	consequential: true,
	payload,
	async execute(ctx, input) {
		if (ctx.call.from_e164 === null)
			return { status: "unavailable", code: "no_caller_id" };
		const owned = await isOwnedUpcoming(
			ctx.deps,
			input.appointment_id,
			ctx.call.from_e164,
		);
		if (owned === undefined) return NOT_YOURS;
		const slot = await checkSlot(
			ctx.deps,
			new Date(input.new_starts_at),
			owned.id,
		);
		if (!slot.ok) return slotProblem(ctx, slot.error.code);
		const readBack = `I'll move your appointment on ${slotLabel(ctx, owned)} to ${slotLabel(ctx, slot.value)}.`;
		return proposeAction(
			ctx,
			"reschedule_appointment",
			{
				appointment_id: owned.id,
				new_starts_at: slot.value.starts_at.toISOString(),
			},
			readBack,
		);
	},
	async commit(ctx, confirmed) {
		const moved = await rescheduleAppointment(ctx.deps, {
			call_id: ctx.call.call_id,
			appointment_id: confirmed.appointment_id,
			from_e164: ctx.call.from_e164,
			new_starts_at: new Date(confirmed.new_starts_at),
		});
		if (!moved.ok) {
			return moved.error.code === "not_your_appointment"
				? NOT_YOURS
				: slotProblem(ctx, moved.error.code);
		}
		if (moved.value.status === "owner_will_handle") return OWNER_WILL_HANDLE;
		const label = slotLabel(ctx, moved.value);
		return {
			status: "ok",
			data: {
				appointment_id: moved.value.appointment_id,
				starts_at: moved.value.starts_at.toISOString(),
				label,
			},
			say: `Done. Your appointment is now ${label}.`,
		};
	},
});
