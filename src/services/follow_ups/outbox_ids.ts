import { inArray } from "drizzle-orm";
import { followUpOutbox } from "../../db/schema.js";
import type { ServiceDeps } from "../deps.js";

/** The message each of these queue rows made, by the row's id; a row that made none is not in it. */
export async function outboxIdsOf(
	deps: ServiceDeps,
	queue_ids: readonly string[],
): Promise<Map<string, string>> {
	if (queue_ids.length === 0) return new Map();
	const rows = await deps.db
		.select({ id: followUpOutbox.id, queue_id: followUpOutbox.queueId })
		.from(followUpOutbox)
		.where(inArray(followUpOutbox.queueId, [...queue_ids]));
	return new Map(rows.map((row) => [row.queue_id, row.id]));
}
