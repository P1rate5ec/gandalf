import { z } from "zod";
import { recordChangeRequest } from "../../services/appointment_changes.js";
import { defineTool } from "../registry.js";
import { tier3Line } from "../tier3_lines.js";
import { describe } from "./common.js";

/**
 * Wave 3 task 3a (K-01, K-08): a request to move an appointment is an owner task and nothing
 * else. It takes no arguments, reads no appointment or slot, proposes and commits nothing, and
 * speaks SL-2 (or SL-4 when the team has no way to reach the caller). The registry reduces its
 * result again (task 3b).
 */
export const rescheduleAppointmentTool = defineTool({
	name: "reschedule_appointment",
	scope: "public",
	description: describe(
		"Pass the caller's request to move an appointment to the team. It takes no arguments. It changes nothing and reads nothing. Never call get_my_appointments first.",
	),
	args: z.strictObject({}),
	tier: 3,
	async execute(ctx) {
		const { task_id } = await recordChangeRequest(ctx.deps, {
			call_id: ctx.call.call_id,
			change: "reschedule",
		});
		return {
			status: "ok",
			code: "owner_task",
			data: { task_id },
			speak: await tier3Line(ctx, "reschedule_appointment", "change"),
		};
	},
});
