import { upsertTaskForCall } from "../../services/intake.js";
import type { ToolContext, ToolResult } from "../registry.js";

/**
 * Caller ID is not authority (wave 3, K-01, T4-1). Listing, moving or cancelling
 * an appointment from a call files one owner task and says the same line whether
 * or not a matching appointment exists. The model is not given an id, a time, or
 * a yes or no.
 */
export const PASSED_TO_TEAM =
	"I'll ask the team to take care of that and follow up with you.";

const GUIDANCE =
	"The team will follow up. Do not say whether an appointment exists, and do not invent a time.";

export async function passAppointmentToTeam(
	ctx: ToolContext,
	title: string,
): Promise<ToolResult> {
	await upsertTaskForCall(ctx.deps, ctx.call.call_id, {
		kind: "appointment_change_notice",
		title,
		body: "A caller asked about an appointment. Caller ID was not treated as authority. Nothing was listed, moved or cancelled.",
		actor: "receptionist",
		match: "kind_and_title",
	});
	return {
		status: "ok",
		code: "passed_to_team",
		data: { guidance: GUIDANCE },
		speak: PASSED_TO_TEAM,
	};
}
