import { asc, gt, max } from "drizzle-orm";
import { ownerAgentEvents } from "../../db/schema.js";
import { visibleJson } from "../../domain/owner_agent/canonical.js";
import type { OwnerEventKind } from "../../domain/owner_agent/vocabulary.js";
import type { DbOrTx, ServiceDeps } from "../deps.js";
import { scrubText } from "./agent_redact.js";

/*
 * The owner's event stream: one durable, ordered list. The page (SSE) and later the voice
 * client read it by id, so a dropped connection loses nothing. `speak` is plain words.
 */

const MAX_SPEAK = 1500;

export interface OwnerEvent {
	id: number;
	task_id: string | null;
	run_id: string | null;
	kind: string;
	ref_id: string | null;
	speak: string;
	created_at: Date;
}

export async function recordEvent(
	db: DbOrTx,
	deps: ServiceDeps,
	event: {
		/** Absent: it belongs to no task (a reminder, a briefing). */
		task_id?: string;
		run_id?: string;
		kind: OwnerEventKind;
		ref_id?: string;
		speak: string;
	},
): Promise<void> {
	await db.insert(ownerAgentEvents).values({
		taskId: event.task_id ?? null,
		runId: event.run_id ?? null,
		kind: event.kind,
		refId: event.ref_id ?? null,
		speak: visibleJson(scrubText(event.speak)).slice(0, MAX_SPEAK),
		createdAt: deps.clock.now(),
	});
}

export function eventsAfter(
	deps: ServiceDeps,
	after_id: number,
	limit = 100,
): Promise<OwnerEvent[]> {
	return deps.db
		.select({
			id: ownerAgentEvents.id,
			task_id: ownerAgentEvents.taskId,
			run_id: ownerAgentEvents.runId,
			kind: ownerAgentEvents.kind,
			ref_id: ownerAgentEvents.refId,
			speak: ownerAgentEvents.speak,
			created_at: ownerAgentEvents.createdAt,
		})
		.from(ownerAgentEvents)
		.where(gt(ownerAgentEvents.id, after_id))
		.orderBy(asc(ownerAgentEvents.id))
		.limit(limit);
}

/** Where a new listener starts, when it has no last event id. */
export async function lastEventId(deps: ServiceDeps): Promise<number> {
	const [row] = await deps.db
		.select({ id: max(ownerAgentEvents.id) })
		.from(ownerAgentEvents);
	return row?.id ?? 0;
}
