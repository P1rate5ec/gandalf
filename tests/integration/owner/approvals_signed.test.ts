// FROZEN (plan 2026-11-30 owner phone app, Task 6; RED written by the test author). Implementers
// may not edit this file. Tier-2 approvals answered by the paired phone's signature (D-142,
// D-143), on a migrated database (PGlite). The server builds the signed request from the stored
// row, never from what the phone sends; judges expiry by its own clock; takes an answer once; and
// refuses a removed phone, a stopped task, another approval's signature and a changed payload.
// Review Focus of the plan: replay, removed device / Stop, payload hash, the phone's clock.
import {
	createHash,
	generateKeyPairSync,
	type KeyObject,
	randomUUID,
	sign,
} from "node:crypto";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { canonicalJson } from "../../../src/domain/owner_agent/canonical.js";
import {
	decideOwnerApproval,
	decidePhoneApproval,
} from "../../../src/services/owner/agent_approval_decision.js";
import {
	claimApproved,
	closeOpenApprovals,
	getApproval,
	proposeApproval,
	sha256Hex,
} from "../../../src/services/owner/agent_approvals.js";
import { createRun } from "../../../src/services/owner/agent_runs.js";
import {
	createTask,
	requestStop,
} from "../../../src/services/owner/agent_tasks.js";
import {
	completePairing,
	removeDevice,
	startPairing,
} from "../../../src/services/owner/phone_devices.js";
import { createTestDeps, type TestDeps } from "../services/support.js";

interface Phone {
	pub: Buffer;
	key_id: string;
	private: KeyObject;
}
function newKey(): Phone {
	const { publicKey, privateKey } = generateKeyPairSync("ec", {
		namedCurve: "P-256",
	});
	const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
	const pub = Buffer.concat([
		Buffer.from([4]),
		Buffer.from(jwk.x, "base64url"),
		Buffer.from(jwk.y, "base64url"),
	]);
	return {
		pub,
		key_id: createHash("sha256")
			.update(pub)
			.digest()
			.subarray(0, 8)
			.toString("hex"),
		private: privateKey,
	};
}

let deps: TestDeps;
let taskId: string;
let runId: string;
let phone: Phone;
let deviceId: string;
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
	phone = newKey();
	const { code } = await startPairing(deps);
	const paired = await completePairing(deps, {
		code,
		device_name: "Bobby's iPhone",
		key_id: phone.key_id,
		pub: phone.pub.toString("base64"),
	});
	if (!("device_id" in paired)) throw new Error("the phone did not pair");
	deviceId = paired.device_id;
});
afterEach(() => deps.close());

const PAYLOAD = canonicalJson({
	amount_minor: 50_000,
	currency: "CAD",
	to: "Pat Example",
});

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

interface Stored {
	tier: number;
	nonce: string | null;
	summary: string;
	payload_sha256: string;
	created_at: Date;
	expires_at: Date;
}
async function stored(id: string): Promise<Stored> {
	const [row] = (
		await deps.db.execute(
			sql`select tier, nonce, summary, payload_sha256, created_at, expires_at from owner_agent_approvals where id = ${id}`,
		)
	).rows as Record<string, unknown>[];
	if (row === undefined) throw new Error("no row");
	return {
		tier: Number(row.tier),
		nonce: (row.nonce as string | null) ?? null,
		summary: row.summary as string,
		payload_sha256: row.payload_sha256 as string,
		created_at: new Date(row.created_at as string | Date),
		expires_at: new Date(row.expires_at as string | Date),
	};
}

/** What the phone is shown and signs, built from the row as the server must build it. */
async function requestFor(id: string, device_id = deviceId) {
	const row = await stored(id);
	return {
		v: 1,
		approval_id: id,
		payload_sha256: row.payload_sha256,
		summary: row.summary,
		tier: row.tier,
		nonce: row.nonce,
		expires_at: row.expires_at.toISOString(),
		device_id,
	};
}
const signOver = (key: KeyObject, request: unknown) =>
	sign("sha256", Buffer.from(`${canonicalJson(request)}\napprove`, "utf8"), {
		key,
		dsaEncoding: "der",
	});

const approve = (
	approval_id: string,
	signature: Buffer | undefined,
	over: Partial<{ device_id: string; key_id: string }> = {},
) =>
	decidePhoneApproval(deps, {
		approval_id,
		device_id: over.device_id ?? deviceId,
		decision: "approve",
		key_id: over.key_id ?? phone.key_id,
		...(signature === undefined ? {} : { signature }),
	});
const refusal = (r: { ok: boolean; error?: { code: string } }) =>
	r.ok ? "ok" : r.error?.code;
const claim = (id: string, payload_text = PAYLOAD, action = "payment") =>
	claimApproved(deps, { approval_id: id, run_id: runId, action, payload_text });

describe("a tier-2 approval as proposed", () => {
	test("is stored with tier 2, a 128-bit nonce of its own, and 120 s to live", async () => {
		const a = await propose();
		const b = await propose();
		const ra = await stored(a);
		const rb = await stored(b);
		expect(ra.tier).toBe(2);
		expect(ra.nonce).toMatch(/^[0-9a-f]{32}$/);
		expect(rb.nonce).toMatch(/^[0-9a-f]{32}$/);
		expect(ra.nonce).not.toBe(rb.nonce);
		expect(ra.expires_at.getTime() - ra.created_at.getTime()).toBe(120_000);
	});

	test("changing tiers is proposed at tier 3", async () => {
		expect((await stored(await propose("change_tiers"))).tier).toBe(3);
	});
});

describe("the phone's signed yes", () => {
	test("approves once, as `phone_signed`, and the act runs once", async () => {
		const id = await propose();
		const signature = signOver(phone.private, await requestFor(id));
		const first = await approve(id, signature);
		expect(first).toEqual({ ok: true, value: { state: "approved" } });
		expect(await getApproval(deps, id)).toMatchObject({
			state: "approved",
			decided_by: "owner",
			decided_via: "phone_signed",
		});
		expect(await claim(id)).toEqual({ ok: true });
		expect(await claim(id)).toEqual({ ok: false, code: "already_used" });
	});

	test("the same signature sent twice: the second is `already_decided`, and nothing runs twice", async () => {
		const id = await propose();
		const signature = signOver(phone.private, await requestFor(id));
		expect((await approve(id, signature)).ok).toBe(true);
		expect(refusal(await approve(id, signature))).toBe("already_decided");
		expect(await claim(id)).toEqual({ ok: true });
		expect(await claim(id)).toEqual({ ok: false, code: "already_used" });
	});

	test("a signature for approval A sent for approval B is `bad_signature`, and B stays open", async () => {
		const a = await propose();
		const b = await propose();
		const sigA = signOver(phone.private, await requestFor(a));
		expect(refusal(await approve(b, sigA))).toBe("bad_signature");
		expect((await getApproval(deps, b))?.state).toBe("open");
		// A's own signature still works for A.
		expect((await approve(a, sigA)).ok).toBe(true);
	});

	test("an approve without a signature, with another key, or naming another key_id is `bad_signature`", async () => {
		const id = await propose();
		const request = await requestFor(id);
		expect(refusal(await approve(id, undefined))).toBe("bad_signature");
		const stranger = newKey();
		expect(
			refusal(await approve(id, signOver(stranger.private, request))),
		).toBe("bad_signature");
		expect(
			refusal(
				await approve(id, signOver(phone.private, request), {
					key_id: stranger.key_id,
				}),
			),
		).toBe("bad_signature");
		expect(
			refusal(
				await approve(
					id,
					Buffer.from(signOver(phone.private, request).toString("base64")),
				),
			),
		).toBe("bad_signature");
		expect((await getApproval(deps, id))?.state).toBe("open");
	});

	test("a decline needs no signature", async () => {
		const id = await propose();
		const r = await decidePhoneApproval(deps, {
			approval_id: id,
			device_id: deviceId,
			decision: "decline",
		});
		expect(r).toEqual({ ok: true, value: { state: "declined" } });
		expect(await claim(id)).toEqual({ ok: false, code: "not_approved" });
	});
});

describe("expiry is the server's clock alone", () => {
	test("past expires_at by the server clock: `expired`, though the signature is good", async () => {
		const id = await propose();
		const signature = signOver(phone.private, await requestFor(id));
		deps.clock.advance(120_001);
		expect(refusal(await approve(id, signature))).toBe("expired");
		expect((await getApproval(deps, id))?.state).not.toBe("approved");
	});

	test("a phone that signs a later expiry (its clock is wrong, or it lies) is `bad_signature`", async () => {
		const id = await propose();
		const request = await requestFor(id);
		const later = {
			...request,
			expires_at: new Date(
				Date.parse(request.expires_at) + 365 * 86_400_000,
			).toISOString(),
		};
		expect(refusal(await approve(id, signOver(phone.private, later)))).toBe(
			"bad_signature",
		);
		expect((await getApproval(deps, id))?.state).toBe("open");
	});
});

describe("who may answer which tier", () => {
	test("a spoken yes to a tier-2 approval is `needs_phone`", async () => {
		const id = await propose();
		const r = await decideOwnerApproval(deps, {
			approval_id: id,
			shown_sha256: sha256Hex(PAYLOAD),
			answer: "approve",
			via: "owner_voice",
		});
		expect(refusal(r)).toBe("needs_phone");
		expect((await getApproval(deps, id))?.state).toBe("open");
	});

	test("a tier-3 approval answered from the phone is `at_the_mac`, even with a good signature", async () => {
		const id = await propose("change_tiers");
		const signature = signOver(phone.private, await requestFor(id));
		expect(refusal(await approve(id, signature))).toBe("at_the_mac");
		expect((await getApproval(deps, id))?.state).toBe("open");
	});
});

describe("a removed phone, and Stop, while an approval is open", () => {
	test("after removeDevice the phone's good signature is refused (`no_device`), and the approval stays open", async () => {
		const id = await propose();
		const signature = signOver(phone.private, await requestFor(id));
		await removeDevice(deps, deviceId, "mac");
		expect(refusal(await approve(id, signature))).toBe("no_device");
		expect((await getApproval(deps, id))?.state).toBe("open");
	});

	test("a device that was never paired is `no_device`", async () => {
		const id = await propose();
		const other = randomUUID();
		const signature = signOver(phone.private, await requestFor(id, other));
		expect(refusal(await approve(id, signature, { device_id: other }))).toBe(
			"no_device",
		);
		expect(
			refusal(await approve(id, signature, { device_id: "not-a-uuid" })),
		).toBe("no_device");
	});

	test("once the task is stopped and its approvals closed, the phone's good signature approves nothing", async () => {
		const id = await propose();
		const signature = signOver(phone.private, await requestFor(id));
		await requestStop(deps, taskId);
		await closeOpenApprovals(deps, taskId, "stopped");
		const r = await approve(id, signature);
		expect(r.ok).toBe(false);
		expect(["expired", "already_decided"]).toContain(refusal(r));
		expect((await getApproval(deps, id))?.state).not.toBe("approved");
		expect(await claim(id)).toMatchObject({ ok: false });
	});
});

describe("what the phone showed is what runs", () => {
	test("the payload changed in the row after the phone was asked: refused", async () => {
		const id = await propose();
		const signature = signOver(phone.private, await requestFor(id));
		const other = canonicalJson({
			amount_minor: 5_000_000,
			currency: "CAD",
			to: "Someone Else",
		});
		await deps.db.execute(
			sql`update owner_agent_approvals set payload_text = ${other}, payload_sha256 = ${sha256Hex(other)} where id = ${id}`,
		);
		const r = await approve(id, signature);
		expect(r.ok).toBe(false);
		expect(["bad_signature", "tampered"]).toContain(refusal(r));
		expect((await getApproval(deps, id))?.state).toBe("open");
	});

	test("approved, then the payload changed before it runs: execution re-checks the row and refuses", async () => {
		const id = await propose();
		expect(
			(await approve(id, signOver(phone.private, await requestFor(id)))).ok,
		).toBe(true);
		const other = canonicalJson({
			amount_minor: 5_000_000,
			currency: "CAD",
			to: "Someone Else",
		});
		await deps.db.execute(
			sql`update owner_agent_approvals set payload_text = ${other} where id = ${id}`,
		);
		expect(await claim(id, other)).toEqual({ ok: false, code: "mismatch" });
		expect(await claim(id, PAYLOAD)).toEqual({ ok: false, code: "mismatch" });
	});
});
