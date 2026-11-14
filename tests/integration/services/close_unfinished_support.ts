// Helpers for the wave 2 task 13 service proofs (close_unfinished*.test.ts): calls written
// through the services, actions proposed, heard, confirmed, failed or closed through the
// services, and the rows the settle may write (contacts, tasks, audits). The new functions of
// action_close.ts are loaded per test, so a missing export fails each test by name. Personal
// values are synthetic and obviously fake.
import { and, asc, eq } from "drizzle-orm";
import { expect } from "vitest";
import {
	auditEvents,
	calls,
	contacts,
	jobSites,
	pendingActions,
	tasks,
} from "../../../src/db/schema.js";
import { closeAction } from "../../../src/services/action_close.js";
import { confirmAndRun } from "../../../src/services/action_commit.js";
import { appendTurn, startCall } from "../../../src/services/calls.js";
import type { ServiceDeps } from "../../../src/services/deps.js";
import {
	noteReadBackSpoken,
	type PendingActionRow,
	propose,
} from "../../../src/services/pending_actions.js";
import type { TestDeps } from "./support.js";

export const CA = {
	locale: { default_country: "CA", timezone: "America/Toronto" },
};

/** The brief's titles and bodies (verbatim), and today's review bodies (finalize.ts). */
export const FOLLOW_UP_TITLE = "Caller did not finish confirming a request";
export const REVIEW_TITLE = "Review unconfirmed caller details";
export const REJECTED_TITLE = "Review caller details the caller rejected";
export const REJECTED_BODY =
	"The caller rejected or corrected the details read back, and the call ended before new details were confirmed. Nothing was stored; call back to take them again.";
export const PROPOSED_BODY =
	"The call ended before the caller confirmed the details read back. They are stored flagged unverified; confirm them with the caller.";
export const FAILED_BODY =
	"The caller confirmed these details on the call, but saving them did not go through. Details were stored unverified. Confirm them with the caller.";
/** Addition D, ruling M as changed by ruling T (fix round 1), verbatim. */
export const PARTIAL_BODY =
	"The call ended before the caller confirmed the details read back. Some of them were not stored, so that details already on record are not overwritten; the call record has them. Confirm them with the caller.";
/** Ruling T: a failed save with values not stored (settle_details.ts BODY.failed_partial), verbatim. */
export const FAILED_PARTIAL_BODY =
	"The caller confirmed these details on the call, but saving them did not go through. Some of them were not stored, so that details already on record are not overwritten; the call record has them. Confirm them with the caller.";
/** Addition E. */
export const NOT_SAVED_TITLE = "Caller gave details that were not saved";

/** Synthetic details: no real person. */
export const ZED = { full_name: "Zed Testfake", phone_e164: "+14165550188" };
export const ZED_VALUES = ["Zed", "Testfake", "4165550188", "555 0188", "0188"];
export const QUY = { full_name: "Quy Testfake", phone_e164: "+14165550177" };
export const BOOKING = {
	starts_at: "2030-01-08T15:00:00.000Z",
	purpose: "porch estimate visit",
};
export const BOOKING_VALUES = ["2030", "porch", "estimate visit"];

export type Statuses = { id: string; tool: string; status: string }[];

export interface CloseApi {
	closeUnfinishedActions(
		deps: ServiceDeps,
		call_id: string,
	): Promise<{ closed: number; task: boolean }>;
	settleUnfinishedAction(
		deps: ServiceDeps,
		call_id: string,
		row: PendingActionRow,
	): Promise<{ task: boolean }>;
	closeOrphanedActions(
		deps: ServiceDeps,
		live_call_ids: readonly string[],
	): Promise<{ calls: number; closed: number }>;
}

/** Fix round 1 (ruling Q) may split the settling half into this module; it is optional. */
const SETTLE_MODULE = new URL(
	"../../../src/services/action_settle.ts",
	import.meta.url,
).href;

/** The task-13 functions of action_close.ts (or its split); throws by name when one is missing. */
export async function closeApi(): Promise<CloseApi> {
	const split = (await import(/* @vite-ignore */ SETTLE_MODULE).catch(
		() => ({}),
	)) as Partial<CloseApi>;
	const module = {
		...split,
		...((await import(
			"../../../src/services/action_close.js"
		)) as unknown as Partial<CloseApi>),
	};
	for (const name of [
		"closeUnfinishedActions",
		"settleUnfinishedAction",
		"closeOrphanedActions",
	] as const)
		if (typeof module[name] !== "function")
			throw new Error(`${name} is not exported from action_close.ts`);
	return module as CloseApi;
}

/** The same functions, loaded at the call, so a test's setup runs (and is checked) first. */
export const close: CloseApi = {
	closeUnfinishedActions: async (deps, call_id) =>
		(await closeApi()).closeUnfinishedActions(deps, call_id),
	settleUnfinishedAction: async (deps, call_id, row) =>
		(await closeApi()).settleUnfinishedAction(deps, call_id, row),
	closeOrphanedActions: async (deps, ids) =>
		(await closeApi()).closeOrphanedActions(deps, ids),
};

/** A call row written through the services, with one caller turn. */
export async function openCall(
	deps: TestDeps,
	provider_call_id = "c1",
	from_e164: string | null = null,
): Promise<string> {
	const { call } = await startCall(deps, {
		provider: "sim",
		provider_call_id,
		from_e164,
		to_e164: null,
		is_simulated: true,
	});
	await callerSays(deps, call.id, "hello");
	return call.id;
}

export function callerSays(deps: TestDeps, callId: string, text = "yes") {
	return appendTurn(deps, callId, { role: "caller", kind: "speech", text });
}

/** Proposes through the services and, unless `heard` is false, reports the read-back played. */
export async function proposeAs(
	deps: TestDeps,
	callId: string,
	tool_name: string,
	payload: Record<string, unknown>,
	options: { heard?: boolean; read_back?: string } = {},
): Promise<string> {
	const read_back = options.read_back ?? `I have the ${tool_name} request.`;
	const { action_id } = await propose(deps, {
		call_id: callId,
		tool_name,
		payload,
		read_back,
	});
	if (options.heard !== false)
		await noteReadBackSpoken(deps, {
			call_id: callId,
			turn_row_id: null,
			spoken_text: `${read_back} Is that right?`,
		});
	return action_id;
}

/** The caller agrees after hearing it; the run ends `ok` (confirmed) or `error` (failed). */
export async function confirmAs(
	deps: TestDeps,
	callId: string,
	actionId: string,
	outcome: "ok" | "error",
): Promise<void> {
	await callerSays(deps, callId, "yes");
	const result = await confirmAndRun(
		deps,
		{ call_id: callId, action_id: actionId, source: "reply_check" },
		async () =>
			outcome === "ok"
				? { status: "ok" }
				: { status: "error", code: "internal" },
		() => ({ status: "error", code: "internal" }),
	);
	if (!result.ok)
		throw new Error(`setup: confirm refused ${result.error.code}`);
}

/** The caller's "No." (declined) or correction (superseded, closed_by caller), by voice. */
export async function closeByCaller(
	deps: TestDeps,
	callId: string,
	actionId: string,
	status: "declined" | "superseded",
): Promise<void> {
	await callerSays(deps, callId, status === "declined" ? "no" : "it's wrong");
	const closed = await closeAction(deps, {
		call_id: callId,
		action_id: actionId,
		status,
		by: "voice",
	});
	if (!closed) throw new Error("setup: closeAction refused");
}

export async function expireBySystem(
	deps: TestDeps,
	callId: string,
	actionId: string,
): Promise<void> {
	const closed = await closeAction(deps, {
		call_id: callId,
		action_id: actionId,
		status: "expired",
		by: "system",
	});
	if (!closed) throw new Error("setup: closeAction refused");
}

export async function actionRow(
	deps: TestDeps,
	id: string,
): Promise<PendingActionRow> {
	const [row] = await deps.db
		.select()
		.from(pendingActions)
		.where(eq(pendingActions.id, id));
	if (row === undefined) throw new Error(`no pending action ${id}`);
	return row;
}

export async function statusesOf(
	deps: TestDeps,
	callId: string,
): Promise<Statuses> {
	return (
		await deps.db
			.select()
			.from(pendingActions)
			.where(eq(pendingActions.callId, callId))
			.orderBy(asc(pendingActions.createdAt), asc(pendingActions.id))
	).map((r) => ({ id: r.id, tool: r.toolName, status: r.status }));
}

export function tasksOf(deps: TestDeps, callId: string) {
	return deps.db
		.select()
		.from(tasks)
		.where(eq(tasks.callId, callId))
		.orderBy(asc(tasks.createdAt), asc(tasks.id));
}

export function auditsOf(deps: TestDeps, callId: string, action?: string) {
	return deps.db
		.select()
		.from(auditEvents)
		.where(
			action === undefined
				? eq(auditEvents.callId, callId)
				: and(eq(auditEvents.callId, callId), eq(auditEvents.action, action)),
		)
		.orderBy(asc(auditEvents.id));
}

/** How many times details were stored unverified for the call (one audit per store). */
export async function storesOf(deps: TestDeps, callId: string) {
	return (await auditsOf(deps, callId, "contact_details_saved_unverified"))
		.length;
}

/** The call's contact when it holds no verified name or phone (stored unverified). */
export async function unverifiedContactsOf(deps: TestDeps, callId: string) {
	const [call] = await deps.db.select().from(calls).where(eq(calls.id, callId));
	if (call?.contactId === null || call?.contactId === undefined) return [];
	return (
		await deps.db.select().from(contacts).where(eq(contacts.id, call.contactId))
	).filter((c) => c.nameVerifiedAt === null && c.phoneVerifiedAt === null);
}

export async function contactCount(deps: TestDeps): Promise<number> {
	return (await deps.db.select().from(contacts)).length;
}

/**
 * Nothing of `values` was written anywhere a settle could write it: no contact or job site
 * at all, no task title or body, no audit data. (The action's own payload keeps them.)
 */
export async function expectNoValueStored(
	deps: TestDeps,
	values: readonly string[],
): Promise<void> {
	expect(await contactCount(deps), "contacts").toBe(0);
	expect((await deps.db.select().from(jobSites)).length, "job sites").toBe(0);
	const written = JSON.stringify({
		tasks: (await deps.db.select().from(tasks)).map((t) => [t.title, t.body]),
		audits: (await deps.db.select().from(auditEvents)).map((a) => a.data),
	});
	for (const value of values) expect(written, value).not.toContain(value);
}

/** No task title or body holds any of `values`. */
export async function expectTasksFreeOf(
	deps: TestDeps,
	callId: string,
	values: readonly string[],
): Promise<void> {
	const text = JSON.stringify(
		(await tasksOf(deps, callId)).map((t) => [t.title, t.body]),
	);
	for (const value of values) expect(text, value).not.toContain(value);
}
