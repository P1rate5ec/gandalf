import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { auditEvents, calls, contacts, pendingActions } from "../db/schema.js";
import { PREFERRED_CONTACT_METHODS } from "../domain/contact/index.js";
import { type AuditEvent, recordAudit } from "./audit.js";
import {
	type CallerDetailsInput,
	saveUnverifiedCallerDetails,
} from "./contacts.js";
import { inTransaction, isUuid, lockCall, type ServiceDeps } from "./deps.js";
import { upsertTaskForCall } from "./intake.js";
import type { PendingActionRow } from "./pending_actions.js";

/** What closed a read-back: the caller's answer (wrong or corrected), or its lapse. */
const VERDICT = {
	declined: "declined",
	superseded: "changed",
	expired: "expired",
} as const;

/** Task 13 (J.4): the audit a system expiry writes with it (the action is the entity). */
export type SystemCloseAudit =
	| "action_lapsed"
	| "read_back_never_heard"
	| "action_expired_at_call_end";

/** The caller closes by voice or keypad; only the system closes a lapsed read-back. */
export type CloseInput = { call_id: string; action_id: string } & (
	| { status: "declined" | "superseded"; by: "voice" | "dtmf" }
	| { status: "expired"; by: "system"; audit?: SystemCloseAudit }
);

/**
 * Task 10: a guarded update from `proposed` closes the action. The caller's decline or
 * correction gets `result: { closed_by: "caller", verdict }` and audits `action_declined` or
 * `action_superseded` `{ tool_name, by }`. Task 11: a system expiry gets `{ closed_by:
 * "system", verdict: "expired" }` and only the audit `audit` names (task 13, J.4; same
 * transaction). False, writing nothing, when the action is not this call's or not proposed.
 */
export async function closeAction(
	deps: ServiceDeps,
	input: CloseInput,
): Promise<boolean> {
	if (!isUuid(input.call_id) || !isUuid(input.action_id)) return false;
	return inTransaction(deps, async (tx, txDeps) => {
		await lockCall(tx, input.call_id);
		const now = txDeps.clock.now();
		const [closed] = await tx
			.update(pendingActions)
			.set({
				status: input.status,
				resolvedAt: now,
				result: {
					closed_by: input.by === "system" ? "system" : "caller",
					verdict: VERDICT[input.status],
				},
			})
			.where(
				and(
					eq(pendingActions.id, input.action_id),
					eq(pendingActions.callId, input.call_id),
					eq(pendingActions.status, "proposed"),
				),
			)
			.returning({
				tool_name: pendingActions.toolName,
				spoken_at: pendingActions.readBackSpokenAt,
			});
		if (closed === undefined) return false;
		const { tool_name } = closed;
		let audit: Pick<AuditEvent, "actor_type" | "action" | "data">;
		if (input.status !== "expired")
			audit = {
				actor_type: input.by === "dtmf" ? "system" : "receptionist",
				action:
					input.status === "declined" ? "action_declined" : "action_superseded",
				data: { tool_name, by: input.by },
			};
		else if (input.audit === "action_expired_at_call_end")
			audit = {
				actor_type: "system",
				action: input.audit,
				data: { tool_name, heard: closed.spoken_at !== null },
			};
		else if (input.audit !== undefined)
			audit = {
				actor_type: "receptionist",
				action: input.audit,
				data: { tool_name },
			};
		else return true;
		await recordAudit(tx, {
			...audit,
			entity_type: "pending_action",
			entity_id: input.action_id,
			call_id: input.call_id,
			at: now,
		});
		return true;
	});
}

// Task 13: nothing is left hanging. Task bodies and audit data hold no caller data: tool
// names, codes, booleans and fixed text only.

const DETAILS = "save_caller_details";
type OwnerTask = { kind: "follow_up" | "review_unverified"; title: string };
const FOLLOW_UP: OwnerTask = {
	kind: "follow_up",
	title: "Caller did not finish confirming a request",
};
const REVIEW: OwnerTask = {
	kind: "review_unverified",
	title: "Review unconfirmed caller details",
};
const REJECTED: OwnerTask = {
	kind: "review_unverified",
	title: "Review caller details the caller rejected",
};
const NOT_SAVED: OwnerTask = {
	kind: "follow_up",
	title: "Caller gave details that were not saved",
};
const SOME_NOT_STORED =
	"Some of them were not stored because confirmed details already exist; the call record has them. Confirm them with the caller.";

const BODY = {
	follow_up: (tool: string) =>
		`The caller did not confirm the ${tool} request read back on this call, so it was not carried out. Read the call record and follow up with the caller.`,
	proposed:
		"The call ended before the caller confirmed the details read back. They are stored flagged unverified; confirm them with the caller.",
	failed:
		"The caller confirmed these details on the call, but saving them did not go through. Details were stored unverified. Confirm them with the caller.",
	/** Ruling M (addition D): values not written over confirmed ones. */
	proposed_partial: `The call ended before the caller confirmed the details read back. ${SOME_NOT_STORED}`,
	failed_partial: `The caller confirmed these details on the call, but saving them did not go through. ${SOME_NOT_STORED}`,
	/** Ruling K: closed during the call, nothing stored (also an unparsable payload). */
	unconfirmed:
		"The caller's details were read back but not confirmed during the call. They have not been stored; the call record has them.",
	rejected:
		"The caller rejected or corrected the details read back, and the call ended before new details were confirmed. Nothing was stored; call back to take them again.",
	not_saved:
		"The caller gave contact details on this call that were not read back or saved. Read the call record and confirm the details with the caller.",
} as const;

const detailsSchema = z.strictObject({
	full_name: z.string().optional(),
	phone_e164: z.string().optional(),
	phone_raw: z.string().optional(),
	email: z.string().optional(),
	address: z.string().optional(),
	preferred_contact_method: z.enum(PREFERRED_CONTACT_METHODS).optional(),
});

type Row = Pick<PendingActionRow, "toolName" | "status" | "result">;

function resultOf(row: Row): Record<string, unknown> {
	return row.result !== null && typeof row.result === "object"
		? (row.result as Record<string, unknown>)
		: {};
}

/** Closed unconfirmed (caller, newer proposal or system), or failed details (addition B). */
function settleable(row: Row): boolean {
	return (
		["expired", "declined", "superseded"].includes(row.status) ||
		(row.toolName === DETAILS && row.status === "failed")
	);
}

/** R3-W2-C1: reads only `status` and `result.closed_by`, never keys a settle merged in. */
function rejectedByCaller(row: Row): boolean {
	return (
		row.status === "declined" ||
		(row.status === "superseded" && resultOf(row).closed_by === "caller")
	);
}

/** One owner task per call, kind and title (never a possible-duplicate review task). */
async function raise(
	deps: ServiceDeps,
	call_id: string,
	task: OwnerTask,
	body: string,
): Promise<true> {
	const input = { ...task, body, match: "kind_and_title" } as const;
	await upsertTaskForCall(deps, call_id, { ...input, actor: "system" });
	return true;
}

async function actionRowOf(
	deps: ServiceDeps,
	call_id: string,
	action_id: string,
): Promise<PendingActionRow | undefined> {
	const [row] = await deps.db
		.select()
		.from(pendingActions)
		.where(
			and(eq(pendingActions.id, action_id), eq(pendingActions.callId, call_id)),
		);
	return row;
}

/** True when a provided value is not what the call's contact holds after the store. */
async function someNotStored(
	deps: ServiceDeps,
	call_id: string,
	details: CallerDetailsInput,
): Promise<boolean> {
	const [row] = await deps.db
		.select({ contact: contacts })
		.from(calls)
		.innerJoin(contacts, eq(contacts.id, calls.contactId))
		.where(eq(calls.id, call_id));
	const c = row?.contact;
	if (c === undefined) return true;
	const differs = (given: string | undefined, ...held: (string | null)[]) =>
		given !== undefined && !held.includes(given);
	return (
		differs(details.full_name, c.fullName) ||
		differs(details.phone_e164, c.phoneE164, c.phoneRaw) ||
		differs(details.phone_raw, c.phoneRaw) ||
		differs(details.email, c.email) ||
		differs(details.preferred_contact_method, c.preferredContactMethod)
	);
}

/**
 * Moved from finalize.ts: a settleable details action not rejected by the caller is stored
 * flagged unverified (R-06), never over a confirmed value, once: under the call lock, in one
 * transaction, `{ stored_unverified: true }` is merged into `result` (other keys kept) and the
 * review task says what was stored (addition D). Returns whether a task stands.
 */
export async function persistUnverifiedDetails(
	deps: ServiceDeps,
	call_id: string,
	action_id: string,
): Promise<boolean> {
	if (!isUuid(call_id) || !isUuid(action_id)) return false;
	return inTransaction(deps, async (tx, txDeps) => {
		await lockCall(tx, call_id);
		const row = await actionRowOf(txDeps, call_id, action_id);
		if (row?.toolName !== DETAILS || !settleable(row) || rejectedByCaller(row))
			return false;
		const result = resultOf(row);
		// Stored before, with its task, in one transaction: nothing more to write.
		if (result.stored_unverified === true) return true;
		let body: string = BODY.unconfirmed;
		const parsed = detailsSchema.safeParse(row.payload);
		if (!parsed.success) {
			await recordAudit(tx, {
				actor_type: "system",
				action: "unverified_details_unparsable",
				entity_type: "pending_action",
				entity_id: row.id,
				call_id,
				data: { tool_name: DETAILS },
				at: txDeps.clock.now(),
			});
		} else {
			const details = Object.fromEntries(
				Object.entries(parsed.data).filter(([, v]) => v !== undefined),
			) as CallerDetailsInput;
			if (await saveUnverifiedCallerDetails(txDeps, call_id, details)) {
				const partial = await someNotStored(txDeps, call_id, details);
				const status = row.status === "failed" ? "failed" : "proposed";
				body = BODY[partial ? (`${status}_partial` as const) : status];
			}
		}
		await tx
			.update(pendingActions)
			.set({ result: { ...result, stored_unverified: true } })
			.where(eq(pendingActions.id, row.id));
		return raise(txDeps, call_id, REVIEW, body);
	});
}

/**
 * Task 13 (R2-W2-B1, R2-W2-C3): settles one `settleable` action, idempotently, re-read first.
 * Another tool: one `follow_up` task, the tool name only in its body. Details rejected by the
 * caller: nothing stored, the rejected-details task. Other details: `persistUnverifiedDetails`.
 * `during_call` (ruling K): details are never stored mid-call; the task says nothing was.
 */
export async function settleUnfinishedAction(
	deps: ServiceDeps,
	call_id: string,
	row: Pick<PendingActionRow, "id">,
	options: { during_call?: boolean } = {},
): Promise<{ task: boolean }> {
	if (!isUuid(call_id) || !isUuid(row.id)) return { task: false };
	const current = await actionRowOf(deps, call_id, row.id);
	if (current === undefined || !settleable(current)) return { task: false };
	const tool = current.toolName;
	if (tool !== DETAILS)
		return {
			task: await raise(deps, call_id, FOLLOW_UP, BODY.follow_up(tool)),
		};
	const midCall = options.during_call === true;
	if (rejectedByCaller(current))
		return {
			task: !midCall && (await raise(deps, call_id, REJECTED, BODY.rejected)),
		};
	if (!midCall)
		return { task: await persistUnverifiedDetails(deps, call_id, current.id) };
	if (resultOf(current).stored_unverified !== true)
		await raise(deps, call_id, REVIEW, BODY.unconfirmed);
	return { task: true };
}

/** Addition E: the call's latest save_caller_details run was refused for its values. */
async function detailsRefusedLast(
	deps: ServiceDeps,
	call_id: string,
): Promise<boolean> {
	const runs = await deps.db
		.select({ data: auditEvents.data })
		.from(auditEvents)
		.where(
			and(
				eq(auditEvents.callId, call_id),
				eq(auditEvents.action, "tool_executed"),
			),
		)
		.orderBy(desc(auditEvents.id));
	const last = runs
		.map((r) => (r.data ?? {}) as Record<string, unknown>)
		.find((d) => d.tool_name === DETAILS);
	return last?.status === "needs_correction" && last.code !== "no_details";
}

/**
 * Task 13: every end path (call end, lost session, start-up, idle sweep); nothing commits.
 * 1. Every `proposed` action is `expired` by the system (`action_expired_at_call_end`).
 * 2. The latest other-tool action and the latest details action (`createdAt` desc, `id`
 *    desc), unless confirmed, are settled.
 * 3. Addition E: the latest details run refused for its values (no details action after it)
 *    raises a follow-up task.
 */
export async function closeUnfinishedActions(
	deps: ServiceDeps,
	call_id: string,
): Promise<{ closed: number; task: boolean }> {
	if (!isUuid(call_id)) return { closed: 0, task: false };
	const actions = () =>
		deps.db
			.select()
			.from(pendingActions)
			.where(eq(pendingActions.callId, call_id))
			.orderBy(desc(pendingActions.createdAt), desc(pendingActions.id));
	let closed = 0;
	for (const row of await actions()) {
		if (row.status !== "proposed") continue;
		const input = { call_id, action_id: row.id, by: "system" } as const;
		const audit = "action_expired_at_call_end" as const;
		if (await closeAction(deps, { ...input, status: "expired", audit }))
			closed++;
	}
	const all = await actions();
	const other = all.find((a) => a.toolName !== DETAILS);
	const details = all.find((a) => a.toolName === DETAILS);
	let task = false;
	for (const latest of [other, details])
		if (latest !== undefined && latest.status !== "confirmed")
			task = (await settleUnfinishedAction(deps, call_id, latest)).task || task;
	if (await detailsRefusedLast(deps, call_id))
		task = await raise(deps, call_id, NOT_SAVED, BODY.not_saved);
	return { closed, task };
}

/**
 * Task 13: start-up and idle sweep. Open calls (`ended_at` null) not in `live_call_ids` with a
 * `proposed` action are closed as at call end; the rows stay open for `/end`. One brain per
 * database is assumed: another process's live calls look orphaned (ruling O).
 */
export async function closeOrphanedActions(
	deps: ServiceDeps,
	live_call_ids: readonly string[],
): Promise<{ calls: number; closed: number }> {
	const live = new Set(live_call_ids);
	const open = await deps.db
		.selectDistinct({ id: calls.id })
		.from(calls)
		.innerJoin(pendingActions, eq(pendingActions.callId, calls.id))
		.where(and(isNull(calls.endedAt), eq(pendingActions.status, "proposed")))
		.orderBy(asc(calls.id));
	const orphans = open.filter(({ id }) => !live.has(id));
	let closed = 0;
	for (const { id } of orphans)
		closed += (await closeUnfinishedActions(deps, id)).closed;
	return { calls: orphans.length, closed };
}
