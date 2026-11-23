import { z } from "zod";
import { defineTool } from "../registry.js";
import { CONFIRM_RULE, describe } from "./common.js";
import { passAppointmentToTeam } from "./pass_to_team.js";

const args = z.strictObject({
	appointment_id: z
		.string()
		.min(1)
		.max(64)
		.describe(
			"Ignored. Caller ID is not authority, so no appointment id is acted on.",
		),
});

export const cancelAppointmentTool = defineTool({
	name: "cancel_appointment",
	scope: "public",
	description: describe(
		"Ask the team to cancel an appointment. Nothing is cancelled on this call: the number they are calling from can be spoofed, so the team confirms it.",
		CONFIRM_RULE,
	),
	args,
	tier: 3,
	async execute(ctx) {
		return passAppointmentToTeam(ctx, "Caller asked to cancel an appointment");
	},
});
