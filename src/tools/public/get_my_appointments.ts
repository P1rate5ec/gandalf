import { z } from "zod";
import { defineTool } from "../registry.js";
import { describe } from "./common.js";
import { passAppointmentToTeam } from "./pass_to_team.js";

export const getMyAppointmentsTool = defineTool({
	name: "get_my_appointments",
	scope: "public",
	description: describe(
		"Ask the team to look up the caller's appointments. The phone number they are calling from is not proof of who they are, so this never lists times or ids. It takes no arguments.",
	),
	args: z.strictObject({}),
	tier: 3,
	async execute(ctx) {
		return passAppointmentToTeam(ctx, "Caller asked about their appointments");
	},
});
