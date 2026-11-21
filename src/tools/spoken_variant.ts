import { countCompletedInvocations } from "../services/tool_invocations.js";
import type { ToolContext } from "./types.js";

/**
 * Wave 3 (plan, "Spoken lines", Variants): the line to speak for `tool_name` on this call. The
 * first use speaks `lines[0]`, the main line; each repeat speaks the next variant, staying on
 * the last. The count is the number of this call's earlier invocations of the same tool that
 * hold a result (the invocation in flight is not counted), so the words depend only on this
 * call's own history, never on another call or on a stored record of a customer.
 */
export async function spokenVariant(
	ctx: ToolContext,
	tool_name: string,
	lines: readonly string[],
): Promise<string> {
	const last = lines.length - 1;
	if (last < 0) throw new Error("spokenVariant: no line to speak");
	const earlier = await countCompletedInvocations(
		ctx.deps,
		ctx.call.call_id,
		tool_name,
	);
	return lines[Math.min(earlier, last)] as string;
}
