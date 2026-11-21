import { z } from "zod";
import { recordChangeRequest } from "../../services/appointment_changes.js";
import { defineTool } from "../registry.js";
import { tier3Line } from "../tier3_lines.js";
import { describe } from "./common.js";

/**
 * Wave 3 task 3a (K-01, K-08; supersedes R-08 and T-05 for a call): a question about what is
 * booked is an owner task. Nothing is listed, and nothing tells the caller whether an appointment
 * or a record exists. It speaks SL-3 (or SL-4 when the team has no way to reach the caller). The
 * registry reduces its result again (task 3b).
 */
export const getMyAppointmentsTool = defineTool({
	name: "get_my_appointments",
	scope: "public",
	description: describe(
		"Use only when the caller asks what is booked for them. It takes no arguments and returns no appointment; it asks the team to help the caller.",
	),
	args: z.strictObject({}),
	tier: 3,
	async execute(ctx) {
		const { task_id } = await recordChangeRequest(ctx.deps, {
			call_id: ctx.call.call_id,
			change: "list",
		});
		return {
			status: "ok",
			code: "owner_task",
			data: { task_id },
			speak: await tier3Line(ctx, "get_my_appointments", "list"),
		};
	},
});
