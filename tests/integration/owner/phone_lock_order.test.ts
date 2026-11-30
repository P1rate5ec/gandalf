// FROZEN (fix round 2, security review F7, mutants M5 and M5b; D-147 rule 3, binding: "locks are taken
// in one order (approval, then device) everywhere"). RED written by the test author; implementers may
// not edit this file. On a migrated database (PGlite); the real-Postgres proof of the deadlock is
// tests/postgres/phone_unpair_lock_order.pgtest.ts.
//
// decidePhoneApproval locks the approval row (FOR UPDATE), then re-reads the device under FOR SHARE.
// unpairPhone today locks the device (FOR UPDATE) and only then the open approvals: two
// transactions can each hold one and wait on the other. Rule: in both, every lock on
// `owner_agent_approvals` that the transaction takes comes before its first lock on
// `phone_devices`. A lock here is a `.for(...)` on a select through the query builder, or an
// UPDATE/DELETE of the table (row locks). Raw SQL is out of this recorder's sight; the pgtest is the
// proof for that.
//
// The recorder wraps deps.db: each transaction (and savepoint) it opens is wrapped the same way, so
// every statement a service makes through `tx` or `txDeps.db` is seen, in order.
import { createHash, generateKeyPairSync } from "node:crypto";
import { getTableName, type Table } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { canonicalJson } from "../../../src/domain/owner_agent/canonical.js";
import type { ServiceDeps } from "../../../src/services/deps.js";
import { decidePhoneApproval } from "../../../src/services/owner/agent_approval_decision.js";
import {
	getApproval,
	proposeApproval,
} from "../../../src/services/owner/agent_approvals.js";
import { createRun } from "../../../src/services/owner/agent_runs.js";
import { createTask } from "../../../src/services/owner/agent_tasks.js";
import {
	completePairing,
	startPairing,
	unpairPhone,
} from "../../../src/services/owner/phone_devices.js";
import { createTestDeps, type TestDeps } from "../services/support.js";

const APPROVALS = "owner_agent_approvals";
const DEVICES = "phone_devices";

const nameOf = (table: unknown): string => {
	try {
		return getTableName(table as Table);
	} catch {
		return "?";
	}
};

/** A query builder whose `.from()` and `.for()` are written down. */
function recordBuilder<T extends object>(
	builder: T,
	log: string[],
	table = "?",
): T {
	return new Proxy(builder, {
		get(target, prop) {
			const value = Reflect.get(target, prop, target) as unknown;
			if (typeof value !== "function") return value;
			if (prop === "then" || prop === "catch" || prop === "finally")
				return value.bind(target);
			return (...args: unknown[]) => {
				const from = prop === "from" ? nameOf(args[0]) : table;
				if (prop === "for") log.push(`lock ${from} ${String(args[0])}`);
				const out = (value as (...a: unknown[]) => unknown).apply(target, args);
				return out !== null &&
					typeof out === "object" &&
					(out === target ||
						typeof (out as { then?: unknown }).then === "function" ||
						prop === "from")
					? recordBuilder(out as object, log, from)
					: out;
			};
		},
	});
}

/** A database or transaction whose statements are written down, in order. */
function recordDb<T extends object>(db: T, log: string[]): T {
	return new Proxy(db, {
		get(target, prop) {
			const value = Reflect.get(target, prop, target) as unknown;
			if (typeof value !== "function") return value;
			const fn = value as (...a: unknown[]) => unknown;
			switch (prop) {
				case "select":
					return (...args: unknown[]) =>
						recordBuilder(fn.apply(target, args) as object, log);
				case "update":
				case "delete":
					return (table: unknown) => {
						log.push(`write ${nameOf(table)} ${String(prop)}`);
						return fn.call(target, table);
					};
				case "execute":
					return (...args: unknown[]) => {
						log.push("raw sql");
						return fn.apply(target, args);
					};
				case "transaction":
					return (work: (tx: object) => unknown, config?: unknown) =>
						fn.call(target, (tx: object) => work(recordDb(tx, log)), config);
				default:
					return fn.bind(target);
			}
		},
	});
}

const locksOn = (entry: string, table: string): boolean =>
	entry === `lock ${table} update` ||
	entry === `lock ${table} share` ||
	entry === `lock ${table} no key update` ||
	entry === `lock ${table} key share` ||
	entry.startsWith(`write ${table} `);

/** Every approval lock comes before the first device lock. */
function approvalThenDevice(log: readonly string[]): {
	approval: number;
	device: number;
	lastApprovalBeforeDevice: boolean;
} {
	const device = log.findIndex((entry) => locksOn(entry, DEVICES));
	const approvals = log
		.map((entry, at) => (locksOn(entry, APPROVALS) ? at : -1))
		.filter((at) => at >= 0);
	return {
		approval: approvals[0] ?? -1,
		device,
		lastApprovalBeforeDevice: approvals.every((at) => at < device),
	};
}

let deps: TestDeps;
let taskId: string;
let runId: string;
let deviceId: string;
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
	deviceId = paired.device_id;
});
afterEach(() => deps.close());

async function openTier2(): Promise<string> {
	const p = await proposeApproval(deps, {
		task_id: taskId,
		run_id: runId,
		tool_call_id: `c${Math.random()}`,
		action: "payment",
		payload_text: canonicalJson({ amount_minor: 50_000, currency: "CAD" }),
		summary: "Refund $500.00 CAD",
	});
	if (!p.ok) throw new Error(p.error.code);
	return p.value.approval_id;
}

const recorded = (log: string[]): ServiceDeps => ({
	...deps,
	db: recordDb(deps.db, log),
});

describe("D-147 rule 3: one lock order, approval then device", () => {
	test("decidePhoneApproval: the approval is locked before the device (control: true today)", async () => {
		const id = await openTier2();
		const log: string[] = [];
		const done = await decidePhoneApproval(recorded(log), {
			approval_id: id,
			device_id: deviceId,
			decision: "decline",
		});
		expect(done.ok).toBe(true);
		const order = approvalThenDevice(log);
		expect(order.approval, log.join(" | ")).toBeGreaterThan(-1);
		expect(order.device, log.join(" | ")).toBeGreaterThan(-1);
		expect(order.approval, log.join(" | ")).toBeLessThan(order.device);
	});

	test("unpairPhone: every approval lock comes before the first device lock", async () => {
		const id = await openTier2();
		const log: string[] = [];
		expect(await unpairPhone(recorded(log), "mac")).toEqual({
			removed: true,
			voided: 1,
		});
		expect((await getApproval(deps, id))?.state).toBe("expired");
		const order = approvalThenDevice(log);
		expect(order.approval, log.join(" | ")).toBeGreaterThan(-1);
		expect(order.device, log.join(" | ")).toBeGreaterThan(-1);
		expect(order.lastApprovalBeforeDevice, log.join(" | ")).toBe(true);
	});

	test("the recorder sees what it claims: unpairPhone's device lock and removal are in the log (control)", async () => {
		await openTier2();
		const log: string[] = [];
		await unpairPhone(recorded(log), "mac");
		expect(log.some((entry) => locksOn(entry, DEVICES))).toBe(true);
		expect(log.some((entry) => entry === `write ${DEVICES} update`)).toBe(true);
	});
});
