import { getConfirmedDetailsForCall } from "../services/call_details.js";
import { callerIdOrNull } from "../services/caller_id.js";
import { OUTCOME } from "./outcome_lines.js";
import { spokenVariant } from "./spoken_variant.js";
import type { ToolContext } from "./types.js";

/** What a tier-3 request asked for: a change (cancel, move) or the list of what is booked. */
export type Tier3Request = "change" | "list";

/**
 * Wave 3 task 3a (K-01; plan rows SL-2, SL-3, SL-4): the line a tier-3 request speaks. The owner
 * task exists in every case; the line only says so.
 *
 * - No caller ID (`callerIdOrNull` of the bound call's stored number is null) and nothing
 *   confirmed on this call: SL-4. The team has no number to use, so the line promises nothing and
 *   asks for one.
 * - Otherwise SL-2 for a change, SL-3 for a list.
 *
 * The variant is chosen by `spokenVariant` from this call's earlier invocations of `tool_name`.
 * Nothing here reads what is on record for the line: the words are the same whatever it holds.
 */
export async function tier3Line(
	ctx: ToolContext,
	tool_name: string,
	request: Tier3Request,
): Promise<string> {
	const unreachable =
		callerIdOrNull(ctx.call.from_e164) === null &&
		(await getConfirmedDetailsForCall(ctx.deps, ctx.call.call_id)) ===
			undefined;
	const lines = unreachable
		? OUTCOME.change_no_contact
		: request === "list"
			? OUTCOME.appointments_by_team
			: OUTCOME.change_requested;
	return spokenVariant(ctx, tool_name, lines);
}
