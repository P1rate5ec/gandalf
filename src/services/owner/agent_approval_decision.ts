import { eq } from "drizzle-orm";
import { ownerAgentApprovals, ownerAgentRuns } from "../../db/schema.js";
import { answerApproval } from "../../domain/approvals/states.js";
import type { ApprovalState } from "../../domain/approvals/vocabularies.js";
import { verifyApproval } from "../../domain/owner_agent/approval_signature.js";
import {
	DECIDED_VIA,
	type DecidedVia,
	LIVE_RUN_STATES,
} from "../../domain/owner_agent/vocabulary.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import { recordAudit } from "../audit.js";
import { inTransaction, isUuid, type ServiceDeps, type Tx } from "../deps.js";
import {
	type ApprovalRow,
	approvalLifetimeMs,
	effectiveTier,
	isIntact,
	sha256Hex,
	signedRequestOf,
} from "./agent_approvals.js";
import { recordEvent } from "./agent_events.js";
import { activeDevice, phoneEverPaired, phonePaired } from "./phone_devices.js";

/*
 * The one place an owner approval is answered. Only src/owner/surface.ts (the signed-in
 * inspection page, the owner's terminal and his voice) and the owner's phone server
 * (src/owner/phone, through its command) import it. No tool, adapter or loop file may
 * (tests/security/owner_agent_boundaries.test.ts).
 *
 * Tiers (D-142, D-146 rule 2, D-147 rule 2): a spoken yes approves tier 0 and 1; tier 2 needs
 * the paired phone's signature (`needs_phone`) or the Mac while a phone is paired; once a phone
 * has ever been paired and none is now, tier 2 is the Mac's (`at_the_mac`, or pair again); only
 * while no phone was ever paired does a spoken yes for the exact act approve tier 2 (its audit
 * says `phone_paired: false`). Tier 3 is the Mac only (`at_the_mac`). A no is always possible,
 * from anywhere.
 */

export type DecisionError =
	| "not_found"
	| "hash_mismatch"
	| "tampered"
	| "run_not_live"
	| "already_answered"
	| "invalid_expiry"
	| "not_permitted"
	| "expired"
	| "needs_phone"
	| "at_the_mac";

/** Ways only decidePhoneApproval may record. */
const PHONE_VIA: ReadonlySet<string> = new Set(["phone_signed", "phone"]);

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
	return inTransaction(deps, async (tx, txDeps) => {
		const no = (code: DecisionError) => err({ code });
		if (!isUuid(input.approval_id)) return no("not_found");
		if (!DECIDED_VIA.includes(input.via) || PHONE_VIA.has(input.via))
			return no("not_permitted");
		const [row] = await tx
			.select()
			.from(ownerAgentApprovals)
			.where(eq(ownerAgentApprovals.id, input.approval_id))
			.for("update");
		if (row === undefined) return no("not_found");
		const extra: Record<string, unknown> = {};
		if (input.answer === "approve") {
			const tier = effectiveTier(row);
			if (input.via === "owner_voice" && tier === 3) return no("at_the_mac");
			if (input.via === "owner_voice" && tier === 2) {
				if (await phonePaired(txDeps)) return no("needs_phone");
				if (await phoneEverPaired(txDeps)) return no("at_the_mac");
				extra.phone_paired = false;
			}
			if (input.shown_sha256 !== sha256Hex(row.payloadText))
				return no("hash_mismatch");
			if (!isIntact(row)) return no("tampered");
			if (row.state === "open" && !(await runIsLive(tx, row)))
				return no("run_not_live");
		}
		const answered = answerApproval({
			state: row.state as ApprovalState,
			kind: "owner_action",
			created_at: row.createdAt,
			expires_at: row.expiresAt,
			answer: input.answer,
			actor: "owner_console",
			now: deps.clock.now(),
			...lifetimeOf(row),
		});
		if (!answered.ok) return no(answered.error.code);
		await record(tx, deps, row, answered.value, input.via, extra);
		return ok({ state: answered.value.to });
	});
}

export type PhoneDecisionError =
	| "not_found"
	| "no_device"
	| "bad_signature"
	| "already_decided"
	| "expired"
	| "at_the_mac"
	| "tampered"
	| "run_not_live"
	| "not_permitted";

/**
 * The paired phone's answer (D-143). The device is the one the request authenticated as, and it
 * must still be paired (`no_device`). An approve needs a DER signature, by that device's key,
 * over the request this function builds from the stored row (never from what the phone sends),
 * checked once; the server's clock alone judges expiry. Tier 3 is the Mac's (`at_the_mac`). A
 * decline needs no signature. An answered approval is `already_decided`.
 */
export function decidePhoneApproval(
	deps: ServiceDeps,
	input: {
		approval_id: string;
		device_id: string;
		decision: "approve" | "decline";
		key_id?: string;
		signature?: Uint8Array;
	},
): Promise<Result<{ state: ApprovalState }, { code: PhoneDecisionError }>> {
	return inTransaction(deps, async (tx, txDeps) => {
		const no = (code: PhoneDecisionError) => err({ code });
		if ((await activeDevice(txDeps, input.device_id)) === null)
			return no("no_device");
		if (!isUuid(input.approval_id)) return no("not_found");
		const [row] = await tx
			.select()
			.from(ownerAgentApprovals)
			.where(eq(ownerAgentApprovals.id, input.approval_id))
			.for("update");
		if (row === undefined) return no("not_found");
		// Read again after the approval is locked, and held: a removal that committed while this
		// waited is seen (`no_device`), and one that comes later waits for this decision.
		const device = await activeDevice(txDeps, input.device_id, { lock: true });
		if (device === null) return no("no_device");
		if (row.state !== "open") return no("already_decided");
		const approving = input.decision === "approve";
		if (approving) {
			if (effectiveTier(row) === 3) return no("at_the_mac");
			if (
				row.nonce === null ||
				input.key_id !== device.key_id ||
				input.signature === undefined ||
				!verifyApproval(
					device.pub,
					signedRequestOf(row, device.id),
					input.signature,
				)
			)
				return no("bad_signature");
			if (!isIntact(row)) return no("tampered");
			if (!(await runIsLive(tx, row))) return no("run_not_live");
		} else if (input.decision !== "decline") return no("not_permitted");
		const answered = answerApproval({
			state: row.state as ApprovalState,
			kind: "owner_action",
			created_at: row.createdAt,
			expires_at: row.expiresAt,
			answer: approving ? "approve" : "decline",
			actor: "owner_console",
			now: deps.clock.now(),
			...lifetimeOf(row),
		});
		if (!answered.ok) {
			const code = answered.error.code;
			return no(
				code === "already_answered"
					? "already_decided"
					: code === "invalid_expiry"
						? "tampered"
						: code,
			);
		}
		await record(
			tx,
			deps,
			row,
			answered.value,
			approving ? "phone_signed" : "phone",
			{
				device_id: device.id,
				key_id: device.key_id,
			},
		);
		return ok({ state: answered.value.to });
	});
}

function lifetimeOf(row: ApprovalRow): { lifetime_ms?: number } {
	const lifetime = approvalLifetimeMs(row.tier);
	return lifetime === undefined ? {} : { lifetime_ms: lifetime };
}

async function runIsLive(tx: Tx, row: ApprovalRow): Promise<boolean> {
	const [run] = await tx
		.select({ state: ownerAgentRuns.state })
		.from(ownerAgentRuns)
		.where(eq(ownerAgentRuns.id, row.runId));
	return (LIVE_RUN_STATES as readonly string[]).includes(run?.state ?? "");
}

async function record(
	tx: Tx,
	deps: ServiceDeps,
	row: ApprovalRow,
	answered: { to: ApprovalState; result: string },
	via: DecidedVia,
	extra: Record<string, unknown>,
): Promise<void> {
	const now = deps.clock.now();
	await tx
		.update(ownerAgentApprovals)
		.set({
			state: answered.to,
			decidedAt: now,
			decidedBy: "owner",
			decidedVia: via,
			resultCode: answered.result,
		})
		.where(eq(ownerAgentApprovals.id, row.id));
	await recordEvent(tx, deps, {
		task_id: row.taskId,
		run_id: row.runId,
		kind: "approval_answered",
		ref_id: row.id,
		speak: answered.to === "approved" ? "Approved." : "Refused.",
	});
	await recordAudit(tx, {
		actor_type: "owner",
		action: `owner_approval_${answered.result}`,
		entity_type: "owner_agent_approval",
		entity_id: row.id,
		data: {
			tool: row.action,
			task_id: row.taskId,
			via,
			tier: row.tier,
			payload_sha256: row.payloadSha256,
			...extra,
		},
		at: now,
	});
}
