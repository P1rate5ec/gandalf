import { eq } from "drizzle-orm";
import { ownerAgentApprovals, ownerAgentRuns } from "../../db/schema.js";
import { answerApproval } from "../../domain/approvals/states.js";
import type { ApprovalState } from "../../domain/approvals/vocabularies.js";
import {
	DECIDED_VIA,
	type DecidedVia,
	LIVE_RUN_STATES,
} from "../../domain/owner_agent/vocabulary.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import { recordAudit } from "../audit.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";
import { isIntact, sha256Hex } from "./agent_approvals.js";
import { recordEvent } from "./agent_events.js";

/*
 * The one place an owner approval is answered. Only src/owner/surface.ts imports it, for the
 * signed-in inspection page and the owner's terminal. No tool, adapter or loop file may
 * (tests/security/owner_agent_boundaries.test.ts).
 */

export type DecisionError =
	| "not_found"
	| "hash_mismatch"
	| "tampered"
	| "run_not_live"
	| "already_answered"
	| "invalid_expiry"
	| "not_permitted"
	| "expired";

export function decideOwnerApproval(
	deps: ServiceDeps,
	input: {
		approval_id: string;
		/** SHA-256 of the payload as the owner was shown it. */
		shown_sha256: string;
		answer: "approve" | "decline";
		via: DecidedVia;
	},
): Promise<Result<{ state: ApprovalState }, { code: DecisionError }>> {
	return inTransaction(deps, async (tx) => {
		const no = (code: DecisionError) => err({ code });
		if (!isUuid(input.approval_id)) return no("not_found");
		if (!DECIDED_VIA.includes(input.via)) return no("not_permitted");
		const [row] = await tx
			.select()
			.from(ownerAgentApprovals)
			.where(eq(ownerAgentApprovals.id, input.approval_id))
			.for("update");
		if (row === undefined) return no("not_found");
		const now = deps.clock.now();
		if (input.answer === "approve") {
			if (input.shown_sha256 !== sha256Hex(row.payloadText))
				return no("hash_mismatch");
			if (!isIntact(row)) return no("tampered");
			const [run] = await tx
				.select({ state: ownerAgentRuns.state })
				.from(ownerAgentRuns)
				.where(eq(ownerAgentRuns.id, row.runId));
			if (
				row.state === "open" &&
				!(LIVE_RUN_STATES as readonly string[]).includes(run?.state ?? "")
			)
				return no("run_not_live");
		}
		const answered = answerApproval({
			state: row.state as ApprovalState,
			kind: "owner_action",
			created_at: row.createdAt,
			expires_at: row.expiresAt,
			answer: input.answer,
			actor: "owner_console",
			now,
		});
		if (!answered.ok) return no(answered.error.code);
		await tx
			.update(ownerAgentApprovals)
			.set({
				state: answered.value.to,
				decidedAt: now,
				decidedBy: "owner",
				decidedVia: input.via,
				resultCode: answered.value.result,
			})
			.where(eq(ownerAgentApprovals.id, row.id));
		await recordEvent(tx, deps, {
			task_id: row.taskId,
			run_id: row.runId,
			kind: "approval_answered",
			ref_id: row.id,
			speak: answered.value.to === "approved" ? "Approved." : "Refused.",
		});
		await recordAudit(tx, {
			actor_type: "owner",
			action: `owner_approval_${answered.value.result}`,
			entity_type: "owner_agent_approval",
			entity_id: row.id,
			data: {
				tool: row.action,
				task_id: row.taskId,
				via: input.via,
				payload_sha256: row.payloadSha256,
			},
			at: now,
		});
		return ok({ state: answered.value.to });
	});
}
