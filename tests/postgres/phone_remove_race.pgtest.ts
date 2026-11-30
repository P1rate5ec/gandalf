// FROZEN (security review of the owner phone server, MINOR-5; RED written by the test author).
// Implementers may not edit this file. Run only through `pnpm test:pg` (a real PostgreSQL 15+);
// PGlite's single connection cannot interleave two transactions, so the PGlite proof is the
// sequential one in tests/integration/owner/approvals_signed.test.ts ("after removeDevice ...").
//
// The race: decidePhoneApproval reads the device without a lock, then locks the approval row. If
// removeDevice commits in between, the phone's signature is still taken. Rule: once the removal has
// committed, no approval by that device succeeds. Either fix passes: re-read the device after the
// approval row is locked (the decision is then `no_device`), or lock the device row so the removal
// waits for the decision (the removal then commits after it, and the approval is legitimate).
//
// Interleaving, on three sessions: session A holds the approval row FOR UPDATE; the phone's decision
// (B) starts and waits on that lock; the removal (C) starts and either commits at once or waits;
// then A lets go. Failing outcome: C committed while B was still deciding, and B still approved.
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
	removeDevice,
	startPairing,
} from "../../src/services/owner/phone_devices.js";
import { createScratchPg, pgServiceDeps, type ScratchPg } from "./support.js";

const ADMIN = process.env.PG_TEST_ADMIN_URL as string;
const POLL_MS = 25;
/** How long the removal is given to commit (or show that it waits) before A lets go. */
const SETTLE_MS = 1_500;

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
		if (settled)
			throw new Error("the decision never waited on the approval lock");
		await new Promise((resolve) => setTimeout(resolve, POLL_MS));
	}
}

test("after the phone's removal commits, its signature approves nothing (no device read left unlocked)", async () => {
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
		const order: string[] = [];
		// B: the phone's decision; it reads the device, then waits on the approval row.
		const decision = decidePhoneApproval(depsB, {
			approval_id,
			device_id,
			decision: "approve",
			key_id,
			signature,
		}).then((r) => {
			order.push("decision");
			return r;
		});
		await untilWaiters(1, decision);
		// C: the removal at the Mac.
		const removal = removeDevice(depsC, device_id, "mac").then((r) => {
			order.push("removal");
			return r;
		});
		const end = Date.now() + SETTLE_MS;
		while (Date.now() < end && !order.includes("removal"))
			await new Promise((resolve) => setTimeout(resolve, POLL_MS));
		const removalCommittedFirst = order.includes("removal");
		await holder.query("rollback");
		const [decided, removed] = await Promise.all([decision, removal]);

		expect(removed).toBe(true);
		expect(await activeDevice(depsA, device_id)).toBeNull();
		if (removalCommittedFirst || order[0] === "removal") {
			// The removal committed while the decision was still in flight: it must not approve.
			expect(decided.ok ? "ok" : decided.error.code).toBe("no_device");
			expect((await getApproval(depsA, approval_id))?.state).toBe("open");
		} else {
			// The removal waited for the decision: the approval came first, legitimately.
			expect(order).toEqual(["decision", "removal"]);
		}
	} finally {
		await holder.end().catch(() => undefined);
		await Promise.allSettled([connA.close(), connB.close(), connC.close()]);
	}
});
