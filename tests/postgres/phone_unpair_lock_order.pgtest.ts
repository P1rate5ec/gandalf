// FROZEN (fix round 2, security review F7, mutants M5 and M5b; D-147 rule 3, binding: locks are taken
// in one order, approval then device, everywhere). RED written by the test author; implementers may
// not edit this file. Run only through `pnpm test:pg` (a real PostgreSQL 15+); PGlite's single
// connection cannot interleave two transactions. The PGlite companion is
// tests/integration/owner/phone_lock_order.test.ts (a recorder of the order).
//
// The deadlock: decidePhoneApproval locks the approval row, then the device (FOR SHARE); unpairPhone
// today locks the device (FOR UPDATE), then the open approvals. Interleaving, on three sessions:
// session A holds the approval row FOR UPDATE; the phone's decision (B) starts and waits on it;
// the unpair (C) starts and waits on it too (today after it has locked the device); then A lets go.
// Today B gets the approval and waits on the device, C holds the device and waits on the approval:
// PostgreSQL aborts one of them with 40P01 (deadlock_detected). Rule: neither fails; the phone's
// approve and the removal both finish, in some order, and the outcome is one of the two legitimate
// ones (approved, then removed; or removed first and the decision `no_device`, the approval voided).
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { SequentialIdGenerator } from "../../src/adapters/ids/sequential.js";
import { canonicalJson } from "../../src/domain/owner_agent/canonical.js";
import type { ServiceDeps } from "../../src/services/deps.js";
import { decidePhoneApproval } from "../../src/services/owner/agent_approval_decision.js";
import {
	getApproval,
	proposeApproval,
	signedRequestOf,
} from "../../src/services/owner/agent_approvals.js";
import { createRun } from "../../src/services/owner/agent_runs.js";
import { createTask } from "../../src/services/owner/agent_tasks.js";
import {
	activeDevice,
	completePairing,
	startPairing,
	unpairPhone,
} from "../../src/services/owner/phone_devices.js";
import {
	createScratchPg,
	errorCode,
	pgServiceDeps,
	type ScratchPg,
} from "./support.js";

const ADMIN = process.env.PG_TEST_ADMIN_URL as string;
const POLL_MS = 25;

let scratch: ScratchPg;
beforeAll(async () => {
	scratch = await createScratchPg(ADMIN);
});
afterAll(async () => {
	await scratch?.drop();
});

async function lockWaiters(): Promise<number> {
	const rows = await scratch.admin(
		"select count(*)::int as n from pg_stat_activity where datname = $1 and wait_event_type = 'Lock'",
		[scratch.database],
	);
	return Number(rows[0]?.n ?? 0);
}
async function untilWaiters(n: number, guard: Promise<unknown>): Promise<void> {
	let settled = false;
	const done = (): void => {
		settled = true;
	};
	guard.then(done, done);
	for (;;) {
		if ((await lockWaiters()) >= n) return;
		if (settled) throw new Error("a transaction never waited on a lock");
		await new Promise((resolve) => setTimeout(resolve, POLL_MS));
	}
}

test("unpairPhone and the phone's decision, racing on one approval, never deadlock (approval, then device)", async () => {
	const connA = scratch.connect("owner", 2);
	const connB = scratch.connect("owner", 1);
	const connC = scratch.connect("owner", 1);
	const holder = await scratch.client("owner");
	try {
		const depsA: ServiceDeps = pgServiceDeps(connA.db, {});
		const depsB: ServiceDeps = {
			...pgServiceDeps(connB.db, {}),
			ids: new SequentialIdGenerator(1_000_000),
		};
		const depsC: ServiceDeps = {
			...pgServiceDeps(connC.db, {}),
			ids: new SequentialIdGenerator(2_000_000),
		};

		const task_id = await createTask(depsA, {
			request: "refund Pat",
			source: "terminal",
			runner_id: "r1",
		});
		const run_id = (
			await createRun(depsA, {
				task_id,
				title: "The assistant",
				brief: "b",
				messages: [],
			})
		).run.id;
		const { publicKey, privateKey } = generateKeyPairSync("ec", {
			namedCurve: "P-256",
		});
		const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
		const pub = Buffer.concat([
			Buffer.from([4]),
			Buffer.from(jwk.x, "base64url"),
			Buffer.from(jwk.y, "base64url"),
		]);
		const key_id = createHash("sha256")
			.update(pub)
			.digest()
			.subarray(0, 8)
			.toString("hex");
		const { code } = await startPairing(depsA);
		const paired = await completePairing(depsA, {
			code,
			device_name: "Bobby's iPhone",
			key_id,
			pub: pub.toString("base64"),
		});
		if (!("device_id" in paired)) throw new Error("the phone did not pair");
		const device_id = paired.device_id;
		const payload_text = canonicalJson({
			amount_minor: 50_000,
			currency: "CAD",
			to: "Pat Example",
		});
		const proposed = await proposeApproval(depsA, {
			task_id,
			run_id,
			tool_call_id: "c1",
			action: "payment",
			payload_text,
			summary: "Refund $500.00 CAD to Pat Example",
		});
		if (!proposed.ok) throw new Error(proposed.error.code);
		const approval_id = proposed.value.approval_id;
		const row = await getApproval(depsA, approval_id);
		if (row === undefined) throw new Error("no row");
		const signature = sign(
			"sha256",
			Buffer.from(
				`${canonicalJson(
					signedRequestOf(
						{
							id: row.id,
							payloadSha256: row.payload_sha256,
							summary: row.summary,
							tier: row.tier,
							nonce: row.nonce,
							expiresAt: row.expires_at,
						},
						device_id,
					),
				)}\napprove`,
			),
			{ key: privateKey, dsaEncoding: "der" },
		);

		// A holds the approval row.
		await holder.query("begin");
		await holder.query(
			"select id from owner_agent_approvals where id = $1 for update",
			[approval_id],
		);
		// B: the phone's decision waits on the approval row.
		const decision = decidePhoneApproval(depsB, {
			approval_id,
			device_id,
			decision: "approve",
			key_id,
			signature,
		});
		decision.catch(() => undefined);
		await untilWaiters(1, decision);
		// C: owner:unpair at the Mac waits on the approval row too (today: holding the device).
		const removal = unpairPhone(depsC, "mac");
		removal.catch(() => undefined);
		await untilWaiters(2, Promise.race([decision, removal]));
		await holder.query("rollback");
		const [decided, removed] = await Promise.allSettled([decision, removal]);

		const codes = [decided, removed].map((settled) =>
			settled.status === "rejected"
				? (errorCode(settled.reason) ?? "threw")
				: "ok",
		);
		// 40P01 is the deadlock; nothing may throw at all.
		expect(codes).toEqual(["ok", "ok"]);
		if (decided.status !== "fulfilled" || removed.status !== "fulfilled")
			return;
		expect(removed.value.removed).toBe(true);
		expect(await activeDevice(depsA, device_id)).toBeNull();
		const after = await getApproval(depsA, approval_id);
		if (decided.value.ok) {
			// The decision came first, legitimately; the removal voided nothing.
			expect(after?.state).toBe("approved");
			expect(removed.value.voided).toBe(0);
		} else {
			// The removal came first: the phone's signature approved nothing, and the row is voided.
			expect(decided.value.error.code).toBe("no_device");
			expect(after).toMatchObject({
				state: "expired",
				result_code: "phone_removed",
			});
		}
	} finally {
		await holder.end().catch(() => undefined);
		await Promise.allSettled([connA.close(), connB.close(), connC.close()]);
	}
});
