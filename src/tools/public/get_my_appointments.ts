import { z } from "zod";
import { listUpcomingForCaller } from "../../services/appointment_changes.js";
import { defineTool } from "../registry.js";
import { describe, slotLabel } from "./common.js";

export const getMyAppointmentsTool = defineTool({
	name: "get_my_appointments",
	scope: "public",
	description: describe(
		"List the upcoming appointments booked under the number the caller is calling from. It takes no arguments and can only ever show the caller's own appointments. Use it before rescheduling or cancelling.",
	),
	args: z.strictObject({}),
	consequential: false,
	async execute(ctx) {
		if (ctx.call.from_e164 === null)
			return { status: "unavailable", code: "no_caller_id" };
		const upcoming = await listUpcomingForCaller(ctx.deps, ctx.call.from_e164);
		const appointments = upcoming.map((item) => ({
			appointment_id: item.id,
			starts_at: item.starts_at.toISOString(),
			label: slotLabel(ctx, item),
			purpose: item.purpose,
		}));
		if (appointments.length === 0) {
			return {
				status: "ok",
				data: { appointments },
				say: "I don't see any upcoming appointments under this number.",
			};
		}
		return {
			status: "ok",
			data: { appointments },
			say: `I see ${appointments.map((item) => item.label).join(", and ")}.`,
		};
	},
});
