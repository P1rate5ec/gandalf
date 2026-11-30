import { createHash } from "node:crypto";
import {
	and,
	asc,
	count,
	eq,
	gte,
	inArray,
	isNotNull,
	isNull,
	ne,
	or,
	sql,
} from "drizzle-orm";
import {
	auditEvents,
	ownerAgentApprovals,
	ownerAgentRuns,
} from "../../db/schema.js";
import { approvalHash } from "../../domain/approvals/hash.js";
import {
	approvalExpiresAt,
	isApprovalExpired,
	isValidApprovalExpiry,
} from "../../domain/approvals/states.js";
import { canonicalJson } from "../../domain/owner_agent/canonical.js";
import { LIVE_RUN_STATES } from "../../domain/owner_agent/vocabulary.js";
import { parseDecimalMoney } from "../../domain/pricing/index.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import { recordAudit } from "../audit.js";
import {
	type DbOrTx,
	inTransaction,
	isUuid,
	type ServiceDeps,
} from "../deps.js";
import { requireLiveTask } from "./agent_live.js";

/*
 * The owner agent's approvals: propose, read, use once, close. NOTHING HERE APPROVES: that is
 * agent_approval_decision.ts, which no tool and no part of the loop imports
 * (tests/security/owner_agent_boundaries.test.ts). An approval is for exact bytes: the stored
 * text, its SHA-256, the approval hash of src/domain/approvals, the action, the task and the
 * requester are all compared again, in one transaction, when the act runs (OW-31).
 */

/** Long enough for a command or a message, short enough for the owner to read all of it. */
export const MAX_PAYLOAD_CHARS = 12_000;
export const MAX_APPROVALS_PER_TASK = 20;

export type ApprovalRow = typeof ownerAgentApprovals.$inferSelect;

export const sha256Hex = (text: string): string =>
	createHash("sha256").update(text, "utf8").digest("hex");

const requester = (run_id: string): string => `agent:${run_id}`;

function hashOf(row: {
	action: string;
	payloadText: string;
	expiresAt: Date;
	requestedById: string;
}): string {
	return approvalHash({
		kind: "owner_action",
		action: row.action,
		payload: row.payloadText,
		expires_at: row.expiresAt,
		requested_by_id: row.requestedById,
	});
}

/** The stored row still is what was proposed: both hashes, the requester and the expiry. */
export function isIntact(row: ApprovalRow): boolean {
	return (
		row.payloadSha256 === sha256Hex(row.payloadText) &&
		row.payloadHash === hashOf(row) &&
		row.requestedById === requester(row.runId) &&
		isValidApprovalExpiry("owner_action", row.createdAt, row.expiresAt)
	);
}

export async function proposeApproval(
	deps: ServiceDeps,
	input: {
		task_id: string;
		run_id: string;
		tool_call_id: string;
		action: string;
		payload_text: string;
		summary: string;
	},
): Promise<
	Result<
		{ approval_id: string; payload_sha256: string; created: boolean },
		| { code: "payload_too_large" | "approval_cap" | "mismatch" }
		| { code: SameAct["code"]; message: string }
	>
> {
	if (input.payload_text.length > MAX_PAYLOAD_CHARS)
		return err({ code: "payload_too_large" });
	// After a restart the same call finds its own row; it never gets a second one.
	const [existing] = await deps.db
		.select()
		.from(ownerAgentApprovals)
		.where(
			and(
				eq(ownerAgentApprovals.runId, input.run_id),
				eq(ownerAgentApprovals.toolCallId, input.tool_call_id),
			),
		);
	if (existing !== undefined) {
		if (
			existing.payloadText !== input.payload_text ||
			existing.action !== input.action
		)
			return err({ code: "mismatch" });
		return ok({
			approval_id: existing.id,
			payload_sha256: existing.payloadSha256,
			created: false,
		});
	}
	const [used] = await deps.db
		.select({ n: count() })
		.from(ownerAgentApprovals)
		.where(eq(ownerAgentApprovals.taskId, input.task_id));
	if ((used?.n ?? 0) >= MAX_APPROVALS_PER_TASK)
		return err({ code: "approval_cap" });
	const createdAt = deps.clock.now();
	const row = {
		id: deps.ids.uuid(),
		taskId: input.task_id,
		runId: input.run_id,
		toolCallId: input.tool_call_id.slice(0, 200),
		action: input.action,
		payloadText: input.payload_text,
		payloadSha256: sha256Hex(input.payload_text),
		summary: input.summary.slice(0, 300),
		requestedById: requester(input.run_id),
		createdAt,
		expiresAt: approvalExpiresAt("owner_action", createdAt),
	};
	const same = await inTransaction(deps, async (tx) => {
		await requireLiveTask(tx, input.task_id);
		// A money act this request already did, or is already asking about: no second question.
		const repeat = await sameActLocked(tx, createdAt, {
			task_id: input.task_id,
			action: input.action,
			payload_text: input.payload_text,
			pending: true,
		});
		if (repeat !== undefined) return repeat;
		await tx
			.insert(ownerAgentApprovals)
			.values({ ...row, payloadHash: hashOf(row) });
		await recordAudit(tx, {
			actor_type: "owner",
			action: "owner_approval_proposed",
			entity_type: "owner_agent_approval",
			entity_id: row.id,
			data: { tool: input.action, task_id: input.task_id },
			at: createdAt,
		});
		return undefined;
	});
	if (same !== undefined)
		return err({ code: same.code, message: same.message });
	return ok({
		approval_id: row.id,
		payload_sha256: row.payloadSha256,
		created: true,
	});
}

const approvalColumns = {
	id: ownerAgentApprovals.id,
	task_id: ownerAgentApprovals.taskId,
	run_id: ownerAgentApprovals.runId,
	tool_call_id: ownerAgentApprovals.toolCallId,
	action: ownerAgentApprovals.action,
	payload_text: ownerAgentApprovals.payloadText,
	payload_sha256: ownerAgentApprovals.payloadSha256,
	summary: ownerAgentApprovals.summary,
	state: ownerAgentApprovals.state,
	created_at: ownerAgentApprovals.createdAt,
	expires_at: ownerAgentApprovals.expiresAt,
	decided_at: ownerAgentApprovals.decidedAt,
	decided_by: ownerAgentApprovals.decidedBy,
	decided_via: ownerAgentApprovals.decidedVia,
	result_code: ownerAgentApprovals.resultCode,
	executed_at: ownerAgentApprovals.executedAt,
};

export async function getApproval(deps: ServiceDeps, id: string) {
	if (!isUuid(id)) return undefined;
	const [row] = await deps.db
		.select(approvalColumns)
		.from(ownerAgentApprovals)
		.where(eq(ownerAgentApprovals.id, id));
	return row;
}

/** A task's approvals, oldest first; or every open one when no task is named. */
export async function listApprovals(deps: ServiceDeps, task_id?: string) {
	if (task_id !== undefined && !isUuid(task_id)) return [];
	return deps.db
		.select(approvalColumns)
		.from(ownerAgentApprovals)
		.where(
			task_id === undefined
				? eq(ownerAgentApprovals.state, "open")
				: eq(ownerAgentApprovals.taskId, task_id),
		)
		.orderBy(asc(ownerAgentApprovals.createdAt), asc(ownerAgentApprovals.id))
		.limit(200);
}

export type ClaimCode =
	| "not_found"
	| "mismatch"
	| "not_approved"
	| "already_used"
	| "expired"
	| "run_not_live"
	| SameAct["code"];

/**
 * The only way a gated act starts: takes an approved row, once, for exactly this run, action
 * and payload. Anything else refuses (fail closed). The registry calls it, never the model.
 */
export function claimApproved(
	deps: ServiceDeps,
	input: {
		approval_id: string;
		run_id: string;
		action: string;
		payload_text: string;
	},
): Promise<{ ok: true } | { ok: false; code: ClaimCode; message?: string }> {
	return inTransaction(deps, async (tx) => {
		const no = (code: ClaimCode) => ({ ok: false as const, code });
		if (!isUuid(input.approval_id)) return no("not_found");
		const [row] = await tx
			.select()
			.from(ownerAgentApprovals)
			.where(eq(ownerAgentApprovals.id, input.approval_id))
			.for("update");
		if (row === undefined) return no("not_found");
		if (
			row.runId !== input.run_id ||
			row.action !== input.action ||
			row.payloadText !== input.payload_text ||
			!isIntact(row)
		)
			return no("mismatch");
		if (row.state !== "approved") return no("not_approved");
		if (row.executedAt !== null) return no("already_used");
		const now = deps.clock.now();
		if (isApprovalExpired(row.expiresAt, now)) return no("expired");
		const [run] = await tx
			.select({ state: ownerAgentRuns.state })
			.from(ownerAgentRuns)
			.where(eq(ownerAgentRuns.id, row.runId));
		if (!(LIVE_RUN_STATES as readonly string[]).includes(run?.state ?? ""))
			return no("run_not_live");
		// Two runs of one request with the same money act, each with a yes: only the first runs.
		const repeat = await sameActLocked(tx, now, {
			task_id: row.taskId,
			action: row.action,
			payload_text: row.payloadText,
			exclude_id: row.id,
			pending: false,
		});
		if (repeat !== undefined)
			return { ok: false as const, code: repeat.code, message: repeat.message };
		await tx
			.update(ownerAgentApprovals)
			.set({ executedAt: now })
			.where(eq(ownerAgentApprovals.id, row.id));
		await recordAudit(tx, {
			actor_type: "owner",
			action: "owner_approval_used",
			entity_type: "owner_agent_approval",
			entity_id: row.id,
			data: { tool: row.action, task_id: row.taskId },
			at: now,
		});
		return { ok: true as const };
	});
}

/**
 * The owner's money records (P6b2, idempotency audit 2026-11-30 section 4 rows 1 and 2). The
 * same one twice in one owner request, a short while apart, is the model repeating itself, not
 * a second payment, sale, purchase or return: it is refused before the owner is asked again.
 */
export const ONCE_PER_REQUEST: ReadonlySet<string> = new Set([
	"payment_record",
	"sale_record",
	"purchase_record",
	"return_record",
]);

/**
 * How long after the first act's execution an equal one in the same request is the same act. A
 * run's own work is capped at 15 minutes (DEFAULT_BUDGETS.run_ms), so a repeat the model makes
 * by itself falls inside it. It runs from the earlier act's executed_at, never from its question
 * and never from a refused repeat (a refusal writes no approval row).
 */
export const SAME_ACT_WINDOW_MS = 15 * 60_000;

/** Why the same act again is refused, and what the owner is told (result.data.message). */
export type SameAct = {
	readonly code: "already_recorded" | "may_be_recorded" | "already_asked";
	readonly message: string;
};

export const SAME_ACT: Readonly<Record<SameAct["code"], SameAct>> = {
	already_recorded: {
		code: "already_recorded",
		message:
			"That was recorded in this request a moment ago. If there really is a second one, it needs a new request.",
	},
	may_be_recorded: {
		code: "may_be_recorded",
		message:
			"That may have been recorded in this request: the first try stopped before its outcome was known. Check the record before recording it again.",
	},
	already_asked: {
		code: "already_asked",
		message:
			"The owner is already being asked about that in this request. Wait for that answer.",
	},
};

/** "NMNY": the per-request lock that orders questions and uses of the same money act. */
const SAME_ACT_LOCK_NAMESPACE = 0x4e4d_4e59;

const str = (value: unknown): string =>
	typeof value === "string" ? value : canonicalJson(value ?? null);

/**
 * What makes a money act the same act: its identifying fields only, amounts in integer minor
 * units. Ignored on purpose: payment owner_words, sale sold_at, purchase provenance, return
 * reason (the same act told otherwise is still the same act). An amount that does not parse is
 * compared as its text.
 */
export function actIdentity(
	action: string,
	fields: Readonly<Record<string, unknown>>,
): string | undefined {
	const f = (name: string): unknown => fields[name] ?? null;
	switch (action) {
		case "payment_record": {
			const amount = parseDecimalMoney(str(f("amount")).trim());
			return canonicalJson({
				invoice_id: f("invoice_id"),
				amount_minor: amount.ok ? amount.value : `text:${str(f("amount"))}`,
				method: f("method"),
				received_on: f("received_on"),
			});
		}
		case "sale_record":
			return canonicalJson({
				item_id: f("item_id"),
				contact_id: f("contact_id"),
				quantity: f("quantity"),
				unit_price_minor: f("unit_price_minor"),
				currency: f("currency"),
			});
		case "purchase_record": {
			const lead = str(f("buy_lead_id"));
			return canonicalJson({
				...(lead !== "" && lead !== "null"
					? { buy_lead_id: lead }
					: {
							owner_words: str(f("owner_words"))
								.trim()
								.replace(/\s+/g, " ")
								.toLowerCase(),
						}),
				quantity: f("quantity"),
				unit_cost_minor: f("unit_cost_minor"),
				currency: f("currency"),
			});
		}
		case "return_record":
			return canonicalJson({
				sale_id: f("sale_id"),
				quantity: f("quantity"),
				refund_minor: f("refund_minor"),
				currency: f("currency"),
			});
		default:
			return undefined;
	}
}

/**
 * Whether this owner request (its task, whichever child run) already did this act: an approval
 * for the same action, in the same task, used within the window, whose approved bytes name the
 * same act. With `pending`, an open or approved but unused question for the same act counts
 * too. A use known to have ended not ok (its owner_tool_executed audit) does not block: nothing
 * was recorded. A use with no outcome (cut off by a crash) blocks, worded as "may have been".
 */
async function sameActIn(
	db: DbOrTx,
	now: Date,
	input: {
		task_id: string;
		action: string;
		identity: string;
		exclude_id?: string;
		pending: boolean;
	},
): Promise<SameAct | undefined> {
	const since = new Date(now.getTime() - SAME_ACT_WINDOW_MS);
	const rows = await db
		.select({
			id: ownerAgentApprovals.id,
			payload_text: ownerAgentApprovals.payloadText,
			state: ownerAgentApprovals.state,
			expires_at: ownerAgentApprovals.expiresAt,
			executed_at: ownerAgentApprovals.executedAt,
		})
		.from(ownerAgentApprovals)
		.where(
			and(
				eq(ownerAgentApprovals.taskId, input.task_id),
				eq(ownerAgentApprovals.action, input.action),
				input.exclude_id === undefined
					? undefined
					: ne(ownerAgentApprovals.id, input.exclude_id),
				input.pending
					? or(
							gte(ownerAgentApprovals.executedAt, since),
							and(
								isNull(ownerAgentApprovals.executedAt),
								inArray(ownerAgentApprovals.state, ["open", "approved"]),
							),
						)
					: and(
							isNotNull(ownerAgentApprovals.executedAt),
							gte(ownerAgentApprovals.executedAt, since),
						),
			),
		);
	let found: SameAct | undefined;
	for (const row of rows) {
		let identity: string | undefined;
		try {
			identity = actIdentity(
				input.action,
				JSON.parse(row.payload_text) as Record<string, unknown>,
			);
		} catch {
			identity = undefined; // Bytes that cannot be read: fail closed below.
		}
		if (identity !== undefined && identity !== input.identity) continue;
		if (row.executed_at === null) {
			if (!isApprovalExpired(row.expires_at, now))
				found ??= SAME_ACT.already_asked;
			continue;
		}
		const [outcome] = await db
			.select({ status: sql<string | null>`${auditEvents.data}->>'status'` })
			.from(auditEvents)
			.where(
				and(
					eq(auditEvents.action, "owner_tool_executed"),
					eq(auditEvents.entityType, "owner_agent_task"),
					eq(auditEvents.entityId, input.task_id),
					sql`${auditEvents.data}->>'approval_id' = ${row.id}`,
				),
			)
			.limit(1);
		if (outcome === undefined) found = SAME_ACT.may_be_recorded;
		else if (outcome.status === "ok") return SAME_ACT.already_recorded;
	}
	return found;
}

/**
 * Before the owner is asked: whether this request already did this money act (any of its runs,
 * within the window). Only executed acts count here; a question still open is caught when the
 * call is proposed, so a restarted call that finds its own question is never refused.
 */
export async function sameActInRequest(
	deps: ServiceDeps,
	input: { task_id: string; action: string; args: unknown },
): Promise<SameAct | undefined> {
	if (!ONCE_PER_REQUEST.has(input.action) || !isUuid(input.task_id))
		return undefined;
	const identity = actIdentity(
		input.action,
		input.args as Record<string, unknown>,
	);
	if (identity === undefined) return undefined;
	return sameActIn(deps.db, deps.clock.now(), {
		task_id: input.task_id,
		action: input.action,
		identity,
		pending: false,
	});
}

/** One money act at a time per request: questions and uses of it are ordered by this lock. */
async function lockSameAct(tx: DbOrTx, task_id: string): Promise<void> {
	await tx.execute(
		sql`select pg_advisory_xact_lock(${SAME_ACT_LOCK_NAMESPACE}::int4, hashtext(${task_id}))`,
	);
}

/** The same check, under the lock, for the bytes of a question or of a use. */
async function sameActLocked(
	tx: DbOrTx,
	now: Date,
	input: {
		task_id: string;
		action: string;
		payload_text: string;
		exclude_id?: string;
		pending: boolean;
	},
): Promise<SameAct | undefined> {
	if (!ONCE_PER_REQUEST.has(input.action)) return undefined;
	await lockSameAct(tx, input.task_id);
	let identity: string | undefined;
	try {
		identity = actIdentity(
			input.action,
			JSON.parse(input.payload_text) as Record<string, unknown>,
		);
	} catch {
		return SAME_ACT.may_be_recorded; // Bytes that cannot be read: fail closed.
	}
	if (identity === undefined) return undefined;
	return sameActIn(tx, now, { ...input, identity });
}

/** The system's sweep: a task's open approvals expire (it stopped or ended). */
export async function closeOpenApprovals(
	deps: ServiceDeps,
	task_id: string,
	result_code: string,
	action?: string,
): Promise<number> {
	const rows = await deps.db
		.update(ownerAgentApprovals)
		.set({
			state: "expired",
			decidedAt: deps.clock.now(),
			decidedBy: "system",
			resultCode: result_code.slice(0, 64),
		})
		.where(
			and(
				eq(ownerAgentApprovals.taskId, task_id),
				eq(ownerAgentApprovals.state, "open"),
				action === undefined
					? undefined
					: eq(ownerAgentApprovals.action, action),
			),
		)
		.returning({ id: ownerAgentApprovals.id });
	return rows.length;
}
