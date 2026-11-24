import type { FollowUpContext } from "./context.js";

/** Owner tasks that end a sequence (4, 8, 27) and follow a cancellation (14): slice (b). */
export async function raiseSequenceTasks(
	_ctx: FollowUpContext,
): Promise<number> {
	return 0;
}
