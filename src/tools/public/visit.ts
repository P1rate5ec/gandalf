import { z } from "zod";
import type { VisitProof } from "../../services/appointment_changes.js";
import {
	NEEDS_VISIT_NUMBER,
	VISIT_NOT_MATCHED,
} from "../../services/unproven_visit.js";
import {
	type FoundVisit,
	findVisitByNumber,
	spokenVisitNumber,
	visitsOfCall,
} from "../../services/visit_number.js";
import type { ToolContext, ToolResult } from "../registry.js";
import { alternatives, alternativesSay } from "./common.js";
import { passAppointmentToTeam } from "./pass_to_team.js";

/*
 * Which visit a caller may see, move or cancel: one this call booked, or the one whose visit
 * number the caller gives. The number the caller is calling from proves nothing (D-081).
 */

export const visitNumberArg = z
	.string()
	.trim()
	.min(1)
	.max(40)
	.optional()
	.describe(
		"The eight-digit visit number the caller gives. Leave it out for a visit booked on this call. Write none when the caller does not have it.",
	);

export const proofSchema = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("this_call") }),
	z.strictObject({
		kind: z.literal("visit_number"),
		visit_number: z.string(),
	}),
]);

/** Said once, at the end of a booking. */
export function visitNumberLine(visit_number: string | undefined): string {
	return visit_number === undefined
		? ""
		: ` Your visit number is ${spokenVisitNumber(visit_number)}. Keep it to move or cancel the visit.`;
}

const NEEDS_NUMBER: ToolResult = {
	status: "refused",
	code: NEEDS_VISIT_NUMBER,
	data: {
		guidance:
			"No visit was booked on this call. Ask for the eight-digit visit number they were given at booking. If they do not have it, call this tool again with visit_number none and the team will handle it. Do not say whether a visit exists.",
	},
};

const NOT_MATCHED: ToolResult = {
	status: "refused",
	code: VISIT_NOT_MATCHED,
	data: {
		guidance:
			"That number did not match an upcoming visit. Ask them to repeat it or key it in. If they do not have it, call this tool again with visit_number none.",
	},
};

/** The same for a visit that went away between the read-back and the yes. */
export const VISIT_GONE: ToolResult = {
	status: "refused",
	code: VISIT_NOT_MATCHED,
	speak: "I couldn't make that change, so nothing has changed.",
};

/** The one visit the caller proved, or the answer to give instead. */
export async function provenVisit(
	ctx: ToolContext,
	visit_number: string | undefined,
	teamTitle: string,
): Promise<
	| { ok: true; visit: FoundVisit; proof: VisitProof }
	| { ok: false; result: ToolResult }
> {
	const team = async () => ({
		ok: false as const,
		result: await passAppointmentToTeam(ctx, teamTitle),
	});
	if (ctx.deps.config.scheduling.self_service_changes !== "visit_number")
		return team();
	if (visit_number === undefined) {
		const mine = await visitsOfCall(ctx.deps, ctx.call.call_id);
		const [only] = mine;
		if (mine.length === 1 && only !== undefined)
			return { ok: true, visit: only, proof: { kind: "this_call" } };
		return { ok: false, result: NEEDS_NUMBER };
	}
	if (/^none$/i.test(visit_number)) return team();
	const found = await findVisitByNumber(ctx.deps, {
		call_id: ctx.call.call_id,
		visit_number,
	});
	if (found.status === "locked") return team();
	if (found.status === "not_matched") return { ok: false, result: NOT_MATCHED };
	return {
		ok: true,
		visit: found.visit,
		proof: { kind: "visit_number", visit_number },
	};
}

export async function slotProblem(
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
		speak: alternativesSay(options),
	};
}

export const OWNER_WILL_HANDLE: ToolResult = {
	status: "ok",
	code: "owner_will_handle",
	speak:
		"I've passed your request to the team, and they'll confirm the change with you.",
};
