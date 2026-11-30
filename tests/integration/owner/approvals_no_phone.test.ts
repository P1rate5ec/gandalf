// FROZEN (plan 2026-11-30 owner phone app, Task 7; D-146 rule 2; security review MINOR-4, mutant M4d).
// RED written by the test author; implementers may not edit this file. On a migrated database
// (PGlite), the real decision service.
//
// D-146 rule 2 (binding; it overrides the plan's "at the Mac" fallback): with a phone paired, tier 2
// needs the phone's signature (a spoken yes is `needs_phone`). With NO phone ever paired, a spoken
// yes for the exact act approves tier 2, as before the phone, and the approval's audit row records
// `phone_paired: false`. Tier 3 is never a spoken yes.
// AMENDED by the test author for fix round 2 (D-147 rule 2, binding, amends D-146 rule 2): the
// fallback holds only while no phone has EVER been paired. Once a `phone_devices` row exists
// (removed or not), a tier-2 act with no active phone is done at the Mac (`at_the_mac`), never by a
// spoken yes. The test "the phone that was paired is removed" said the opposite and is amended.
//
// MINOR-4 / M4d: the tier a row is answered at comes from the table, not from the stored tier alone.
// A row written before migration 0020 (tier 1 by default, 72 h to live, no nonce) for a floor action
// cannot be approved by a spoken yes while a phone is paired.
import { createHash, generateKeyPairSync } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { auditEvents } from "../../../src/db/schema.js";
import { approvalHash } from "../../../src/domain/approvals/hash.js";
import { canonicalJson } from "../../../src/domain/owner_agent/canonical.js";
import { decideOwnerApproval } from "../../../src/services/owner/agent_approval_decision.js";
import {
	getApproval,
	proposeApproval,
	sha256Hex,
} from "../../../src/services/owner/agent_approvals.js";
import { createRun } from "../../../src/services/owner/agent_runs.js";
import { createTask } from "../../../src/services/owner/agent_tasks.js";
import {
	completePairing,
	removeDevice,
	startPairing,
} from "../../../src/services/owner/phone_devices.js";
import { CONTROL_ACTION } from "../../../src/tools/owner/computer_grants.js";
import { createTestDeps, type TestDeps } from "../services/support.js";

let deps: TestDeps;
let taskId: string;
let runId: string;
let calls = 0;

beforeEach(async () => {
	deps = await createTestDeps();
	taskId = await createTask(deps, {
		request: "refund Pat",
		source: "terminal",
		runner_id: "r1",
	});
	runId = (
		await createRun(deps, {
			task_id: taskId,
			title: "The assistant",
			brief: "b",
			messages: [],
		})
	).run.id;
});
afterEach(() => deps.close());

const PAYLOAD = canonicalJson({
	amount_minor: 50_000,
	currency: "CAD",
	to: "Pat Example",
});

async function pairPhone(): Promise<string> {
	const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
	const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
	const pub = Buffer.concat([
		Buffer.from([4]),
		Buffer.from(jwk.x, "base64url"),
		Buffer.from(jwk.y, "base64url"),
	]);
	const { code } = await startPairing(deps);
	const paired = await completePairing(deps, {
		code,
		device_name: "Bobby's iPhone",
		key_id: createHash("sha256")
			.update(pub)
			.digest()
			.subarray(0, 8)
			.toString("hex"),
		pub: pub.toString("base64"),
	});
	if (!("device_id" in paired)) throw new Error("the phone did not pair");
	return paired.device_id;
}

async function propose(action = "payment", payload_text = PAYLOAD) {
	const p = await proposeApproval(deps, {
		task_id: taskId,
		run_id: runId,
		tool_call_id: `c${++calls}`,
		action,
		payload_text,
		summary: "Refund $500.00 CAD to Pat Example",
	});
	if (!p.ok) throw new Error(`not proposed: ${p.error.code}`);
	return p.value.approval_id;
}
const voice = (approval_id: string, payload_text = PAYLOAD) =>
	decideOwnerApproval(deps, {
		approval_id,
		shown_sha256: sha256Hex(payload_text),
		answer: "approve",
		via: "owner_voice",
	});
const refusal = (r: { ok: boolean; error?: { code: string } }) =>
	r.ok ? "ok" : r.error?.code;
const approvedAudit = async (id: string) =>
	(await deps.db.select().from(auditEvents)).find(
		(r) => r.action === "owner_approval_approved" && r.entityId === id,
	);

describe("D-146 rule 2: no phone paired", () => {
	test("a spoken yes approves a tier-2 act, recorded as owner_voice with phone_paired false", async () => {
		const id = await propose();
		expect((await getApproval(deps, id))?.tier).toBe(2);
		expect(await voice(id)).toEqual({ ok: true, value: { state: "approved" } });
		expect(await getApproval(deps, id)).toMatchObject({
			state: "approved",
			decided_by: "owner",
			decided_via: "owner_voice",
		});
		expect((await approvedAudit(id))?.data).toMatchObject({
			via: "owner_voice",
			tier: 2,
			phone_paired: false,
		});
	});

	test("every floor kind of today is approved by a spoken yes when no phone is paired", async () => {
		for (const action of [
			"estimate_send",
			"payment_take_back",
			CONTROL_ACTION,
		]) {
			const id = await propose(action);
			expect(refusal(await voice(id)), action).toBe("ok");
		}
	});

	// Amended (D-147 rule 2): this pinned "removed, so a spoken yes approves" (the downgrade).
	test("the phone that was paired is removed: a spoken yes does NOT approve a new tier-2 act (at_the_mac)", async () => {
		const device = await pairPhone();
		const before = await propose();
		expect(refusal(await voice(before))).toBe("needs_phone");
		await removeDevice(deps, device, "mac");
		const after = await propose();
		expect(refusal(await voice(after))).toBe("at_the_mac");
		expect((await getApproval(deps, after))?.state).toBe("open");
		expect(await approvedAudit(after)).toBeUndefined();
	});

	test("tier 3 is never a spoken yes, phone or no phone (control)", async () => {
		const id = await propose("change_tiers", "{}");
		expect(refusal(await voice(id, "{}"))).toBe("at_the_mac");
		expect((await getApproval(deps, id))?.state).toBe("open");
	});

	test("a spoken no is always possible (control)", async () => {
		await pairPhone();
		const id = await propose();
		const r = await decideOwnerApproval(deps, {
			approval_id: id,
			shown_sha256: sha256Hex(PAYLOAD),
			answer: "decline",
			via: "owner_voice",
		});
		expect(r).toEqual({ ok: true, value: { state: "declined" } });
	});
});

describe("D-146 rule 2: a phone paired", () => {
	test("a spoken yes to tier 2 is needs_phone and the approval stays open (control)", async () => {
		await pairPhone();
		const id = await propose();
		expect(refusal(await voice(id))).toBe("needs_phone");
		expect((await getApproval(deps, id))?.state).toBe("open");
	});

	test("admit_skill and extend_specialist are proposed at tier 2, so a spoken yes is needs_phone", async () => {
		await pairPhone();
		for (const action of ["admit_skill", "extend_specialist"]) {
			const id = await propose(action, "{}");
			expect((await getApproval(deps, id))?.tier, action).toBe(2);
			expect(refusal(await voice(id, "{}")), action).toBe("needs_phone");
			expect((await getApproval(deps, id))?.state, action).toBe("open");
		}
	});
});

/** A row as it was written before migration 0020: tier 1, no nonce, an owner action's 72 hours. */
async function asBefore0020(id: string): Promise<void> {
	const [row] = (
		await deps.db.execute(
			sql`select action, payload_text, created_at, requested_by_id from owner_agent_approvals where id = ${id}`,
		)
	).rows as Record<string, unknown>[];
	if (row === undefined) throw new Error("no row");
	const expires = new Date(
		new Date(row.created_at as string | Date).getTime() + 72 * 3_600_000,
	);
	const hash = approvalHash({
		kind: "owner_action",
		action: row.action as string,
		payload: row.payload_text as string,
		expires_at: expires,
		requested_by_id: row.requested_by_id as string,
	});
	await deps.db.execute(
		sql`update owner_agent_approvals set tier = 1, nonce = null, expires_at = ${expires.toISOString()}, payload_hash = ${hash} where id = ${id}`,
	);
}

describe("MINOR-4 (M4d): the table decides, not the stored tier alone", () => {
	test.each(["payment", "estimate_send", CONTROL_ACTION])(
		"a pre-0020 %s row stored at tier 1 is needs_phone to a spoken yes while a phone is paired",
		async (action) => {
			await pairPhone();
			const id = await propose(action);
			await asBefore0020(id);
			expect((await getApproval(deps, id))?.tier).toBe(1);
			const r = await voice(id);
			expect(r.ok).toBe(false);
			expect(refusal(r)).toBe("needs_phone");
			expect((await getApproval(deps, id))?.state).toBe("open");
		},
	);
});
