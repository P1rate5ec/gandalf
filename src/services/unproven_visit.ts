import { and, asc, eq } from "drizzle-orm";
import { auditEvents } from "../db/schema.js";
import type { ServiceDeps } from "./deps.js";
import type { PendingActionRow } from "./pending_actions.js";
import { resultOf } from "./settle_details.js";
import { upsertTaskForCall } from "./tasks.js";

/*
 * Invariant 7 for the visit number (Bobby's ruling, 2026-11-24): a caller who asked to move, cancel
 * or hear about a visit and could not prove it (no number, a wrong one, or a visit gone before
 * the yes) is unfinished business when the call ends, whatever else the call recorded. One task
 * per request, titled as when the tool passes it to the team, so the two are never both filed.
 * Read from the call's own audit trail and actions; the body holds no caller data.
 */

const CANCEL = "cancel_appointment";
const MOVE = "reschedule_appointment";
const LOOK_UP = "get_my_appointments";

/** The team task's title for each visit tool. */
export const VISIT_REQUEST_TITLE = {
	[CANCEL]: "Caller asked to cancel an appointment",
	[MOVE]: "Caller asked to move an appointment",
	[LOOK_UP]: "Caller asked about their appointments",
} as const;
type VisitTool = keyof typeof VISIT_REQUEST_TITLE;

/** What a visit tool answers when the caller has not proven a visit. */
export const NEEDS_VISIT_NUMBER = "needs_visit_number";
export const VISIT_NOT_MATCHED = "visit_not_matched";

const BODY =
	"The caller asked for this, no visit was proven with a visit number, and the call ended. This request was not carried out. Read the call record and call them back.";

const isVisitTool = (name: unknown): name is VisitTool =>
	typeof name === "string" && Object.hasOwn(VISIT_REQUEST_TITLE, name);
const isUnproven = (code: unknown): boolean =>
	code === NEEDS_VISIT_NUMBER || code === VISIT_NOT_MATCHED;

/**
 * The visit tools whose request is still unproven after the call's runs, oldest first. A move or
 * a cancellation that was proposed, or passed to the team, settles every earlier request (one
 * instead of the other is the caller's choice); a look-up settles only a look-up.
 */
async function unprovenRuns(
	deps: ServiceDeps,
	call_id: string,
): Promise<Set<VisitTool>> {
	const runs = await deps.db
		.select({ data: auditEvents.data })
		.from(auditEvents)
		.where(
			and(
				eq(auditEvents.callId, call_id),
				eq(auditEvents.action, "tool_executed"),
			),
		)
		.orderBy(asc(auditEvents.id));
	const open = new Set<VisitTool>();
	for (const run of runs) {
		const data = (run.data ?? {}) as Record<string, unknown>;
		const tool = data.tool_name;
		if (!isVisitTool(tool)) continue;
		if (isUnproven(data.code)) open.add(tool);
		else if (data.status === "ok" || data.status === "needs_confirmation") {
			if (tool === LOOK_UP) open.delete(LOOK_UP);
			else open.clear();
		}
	}
	return open;
}

/** The latest agreed move or cancellation, when its visit had gone before the yes. */
function goneAtCommit(
	actions: readonly PendingActionRow[],
): VisitTool | undefined {
	const latest = actions.find(
		(a) => a.toolName === CANCEL || a.toolName === MOVE,
	);
	return latest?.status === "failed" &&
		isUnproven(resultOf(latest).code) &&
		isVisitTool(latest.toolName)
		? latest.toolName
		: undefined;
}

/** Inside the end's transaction, `actions` latest first. Returns whether a task stands. */
export async function raiseUnprovenVisits(
	deps: ServiceDeps,
	call_id: string,
	actions: readonly PendingActionRow[],
): Promise<boolean> {
	const open = await unprovenRuns(deps, call_id);
	const gone = goneAtCommit(actions);
	if (gone !== undefined) open.add(gone);
	// A change the caller asked for says all that its look-up would.
	if (open.size > 1) open.delete(LOOK_UP);
	for (const tool of open)
		await upsertTaskForCall(deps, call_id, {
			kind: "appointment_change_notice",
			title: VISIT_REQUEST_TITLE[tool],
			body: BODY,
			match: "kind_and_title",
			actor: "system",
		});
	return open.size > 0;
}
