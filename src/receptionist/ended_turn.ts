import { upsertTaskForCall } from "../services/intake.js";
import type { SessionCore } from "./session_core.js";
import type { OutputEvent } from "./types.js";

/*
 * Task 15 rebuild (D-027), EC-2: once the call has ended nothing is proposed, executed or
 * emitted. A turn in flight when the transport ended the call runs on to its end (its words are
 * stored as a row of kind "event": not spoken to anyone), but:
 * - no event of it reaches the transport (`quietAfterEnd`);
 * - the tool calls its model round returned are not run, and no further model round starts;
 *   the owner gets one task naming the registered tools that were not run (`settleAfterEnd`).
 */

const TASK_TITLE = "Call ended before the assistant could act on a request";

/** Passes events through until the call ends; after that every event is dropped (still drained). */
export async function* quietAfterEnd(
	core: SessionCore,
	events: AsyncIterable<OutputEvent>,
): AsyncGenerator<OutputEvent> {
	for await (const event of events) if (!core.ended) yield event;
}

/**
 * The model round returned after the end: its tool calls are not run. One owner task names the
 * registered tools among them that write something (a made-up name is never written, nor a
 * read-only lookup: task 15 round 2, ER-4); best effort, so a failure here
 * never costs the caller the input. Nothing in spool mode, where no task can be stored.
 */
export async function settleAfterEnd(
	core: SessionCore,
	tool_calls: readonly { name: string }[],
): Promise<{ kind: "completed" }> {
	await raiseSkippedTools(core, tool_calls);
	return { kind: "completed" };
}

async function raiseSkippedTools(
	core: SessionCore,
	tool_calls: readonly { name: string }[],
): Promise<void> {
	// ER-4: only tools that write something; a skipped read-only lookup leaves nothing undone.
	const { registry } = core.deps;
	const tools = [
		...new Set(
			tool_calls.map((c) => String(c.name)).filter((n) => registry.writes(n)),
		),
	].sort();
	if (tools.length === 0 || core.mode === "spool" || core.callId === "") return;
	try {
		await upsertTaskForCall(core.services, core.callId, {
			kind: "follow_up",
			title: TASK_TITLE,
			body: `The call ended while the assistant was answering, so it did not run ${tools.join(", ")}. Read the call record and follow up with the caller.`,
			match: "kind_and_title",
			actor: "system",
		});
	} catch (error) {
		core.deps.logger?.warn(
			{
				call_id: core.callId,
				event: "after_end_task_failed",
				error_class:
					error instanceof Error ? error.constructor.name : typeof error,
			},
			"the task for a turn that returned after the end was not written",
		);
	}
}
