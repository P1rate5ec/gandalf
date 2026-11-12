import { z } from "zod";
import {
	cancelAppointment,
	isOwnedUpcoming,
} from "../../services/appointment_changes.js";
import { defineTool } from "../registry.js";
import { CONFIRM_RULE, describe, proposeAction, slotLabel } from "./common.js";
import { NOT_YOURS, OWNER_WILL_HANDLE } from "./reschedule_appointment.js";

const args = z.strictObject({
	appointment_id: z
		.string()
		.min(1)
		.max(64)
		.describe("An appointment_id from get_my_appointments."),
});
const payload = z.strictObject({ appointment_id: z.string() });

export const cancelAppointmentTool = defineTool({
	name: "cancel_appointment",
	scope: "public",
	description: describe(
		"Cancel one of the caller's own upcoming appointments (from get_my_appointments).",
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
		return proposeAction(
			ctx,
			"cancel_appointment",
			{ appointment_id: owned.id },
			`I'll cancel your appointment on ${slotLabel(ctx, owned)}.`,
		);
	},
	async commit(ctx, confirmed) {
		const result = await cancelAppointment(ctx.deps, {
			call_id: ctx.call.call_id,
			appointment_id: confirmed.appointment_id,
			from_e164: ctx.call.from_e164,
		});
		if (!result.ok) return NOT_YOURS;
		if (result.value.status === "owner_will_handle") return OWNER_WILL_HANDLE;
		return {
			status: "ok",
			code: "cancelled",
			say: "Your appointment is cancelled.",
		};
	},
});
