import { and, eq, inArray } from "drizzle-orm";
import { tasks } from "../db/schema.js";
import type { ServiceDeps } from "./deps.js";
import { MAX_TEXT } from "./tasks.js";

/*
 * HR-4 (D-060's rule: captured digits live only in the transcript turn and the contact's phone
 * fields): a callback number withdrawn because its digits were part of a payment card number is
 * named in the call's callback task in fixed words, never by its digits, with a pointer to the
 * transcript. The same line whether the number had been stored (and is withdrawn from the
 * contact) or could not be read with the configured country (and was never stored), on the live
 * path and on replay. Exactly once per task: adding it again changes nothing.
 */

export const WITHDRAWN_PHONE_LINE =
	"A phone number was given and then withdrawn because it matched payment card digits; see the call's transcript.";

/** The import's line for a captured phone that could not be read (spool_import.ts). */
export const UNREADABLE_PHONE_LINE =
	"A phone number was given that could not be read; see the call's transcript.";

/**
 * Adds WITHDRAWN_PHONE_LINE to every open callback task of the call. With `replaceUnreadable`
 * (the record that says so no longer holds any phone), the unreadable-phone line goes: that
 * number is the one withdrawn. Runs inside the caller's transaction, under the call's lock.
 */
export async function noteWithdrawnPhone(
	deps: ServiceDeps,
	call_id: string,
	options: { replaceUnreadable: boolean },
): Promise<void> {
	const open = await deps.db
		.select({ id: tasks.id, body: tasks.body })
		.from(tasks)
		.where(
			and(
				eq(tasks.callId, call_id),
				eq(tasks.kind, "callback"),
				inArray(tasks.status, ["open", "in_progress"]),
			),
		);
	for (const task of open) {
		const before = task.body ?? "";
		const lines = (before === "" ? [] : before.split("\n")).filter(
			(line) => !(options.replaceUnreadable && line === UNREADABLE_PHONE_LINE),
		);
		let body = lines.join("\n");
		if (!lines.includes(WITHDRAWN_PHONE_LINE)) {
			// The line always fits: earlier text gives way at the task's length limit.
			const room = MAX_TEXT - WITHDRAWN_PHONE_LINE.length - 1;
			body = [body.slice(0, room).trimEnd(), WITHDRAWN_PHONE_LINE]
				.filter((part) => part !== "")
				.join("\n");
		}
		if (body === before) continue;
		await deps.db
			.update(tasks)
			.set({ body, updatedAt: deps.clock.now() })
			.where(eq(tasks.id, task.id));
	}
}
