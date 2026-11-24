import { createHash } from "node:crypto";
import { and, asc, count, eq } from "drizzle-orm";
import { ownerAgentApprovals, ownerAgentRuns } from "../../db/schema.js";
import { approvalHash } from "../../domain/approvals/hash.js";
import {
	approvalExpiresAt,
	isApprovalExpired,
	isValidApprovalExpiry,
} from "../../domain/approvals/states.js";
import { LIVE_RUN_STATES } from "../../domain/owner_agent/vocabulary.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import { recordAudit } from "../audit.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";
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
		{ code: "payload_too_large" | "approval_cap" | "mismatch" }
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
	await inTransaction(deps, async (tx) => {
		await requireLiveTask(tx, input.task_id);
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
	});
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
	| "run_not_live";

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
): Promise<{ ok: true } | { ok: false; code: ClaimCode }> {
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
