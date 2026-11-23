import { z } from "zod";
import { defineTool } from "../registry.js";
import { CONFIRM_RULE, describe, isoInstant } from "./common.js";
import { passAppointmentToTeam } from "./pass_to_team.js";

const args = z.strictObject({
	appointment_id: z
		.string()
		.min(1)
		.max(64)
		.describe(
			"Ignored. Caller ID is not authority, so no appointment id is acted on.",
		),
	new_starts_at: isoInstant.describe(
		"Ignored. The team chooses the new time after they confirm who is calling.",
	),
});

export const rescheduleAppointmentTool = defineTool({
	name: "reschedule_appointment",
	scope: "public",
	description: describe(
		"Ask the team to move an appointment. Nothing is moved on this call: the number they are calling from can be spoofed, so the team confirms it.",
		CONFIRM_RULE,
	),
	args,
	tier: 3,
	async execute(ctx) {
		return passAppointmentToTeam(ctx, "Caller asked to move an appointment");
	},
});
