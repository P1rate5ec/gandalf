// FROZEN (security review of the owner phone server, MINOR-2, with D-146 rule 2; RED written by the
// test author). Implementers may not edit this file. On a migrated database (PGlite).
//
// unpairPhone(deps, "mac") is what `pnpm owner:unpair` runs at the Mac: it removes the paired phone
// through removeDevice (its secret and key stop at once; audit `owner_phone_removed` by "mac") and
// voids every open approval that waited on that phone, i.e. every open approval of tier 2: each is
// expired by the system with result code `phone_removed`, so neither the old phone nor, now that no
// phone is paired (D-146 rule 2), a spoken yes can approve it. Open tier-1 and tier-3 approvals are
// not the phone's and stay open.
//
// Interface assumed: in src/services/owner/phone_devices.ts,
//   unpairPhone(deps: ServiceDeps, by: "mac"): Promise<{ removed: boolean; voided: number }>
import {
	createHash,
	generateKeyPairSync,
	type KeyObject,
	sign,
} from "node:crypto";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { auditEvents } from "../../../src/db/schema.js";
import { canonicalJson } from "../../../src/domain/owner_agent/canonical.js";
import type { ServiceDeps } from "../../../src/services/deps.js";
import {
	decideOwnerApproval,
	decidePhoneApproval,
} from "../../../src/services/owner/agent_approval_decision.js";
import {
	getApproval,
	proposeApproval,
	sha256Hex,
	signedRequestOf,
} from "../../../src/services/owner/agent_approvals.js";
import { createRun } from "../../../src/services/owner/agent_runs.js";
import { createTask } from "../../../src/services/owner/agent_tasks.js";
import * as phoneDevices from "../../../src/services/owner/phone_devices.js";
import { createTestDeps, type TestDeps } from "../services/support.js";

type Unpair = (
	deps: ServiceDeps,
	by: "mac",
) => Promise<{ removed: boolean; voided: number }>;
const unpairPhone: Unpair = (deps, by) => {
	const fn = (phoneDevices as unknown as { unpairPhone?: Unpair }).unpairPhone;
	if (typeof fn !== "function")
		throw new Error("phone_devices.ts exports no unpairPhone(deps, by)");
	return fn(deps, by);
};

let deps: TestDeps;
let taskId: string;
let runId: string;
let calls = 0;
let deviceId: string;
let secret: string;
let key: { private: KeyObject; key_id: string };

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
	const { publicKey, privateKey } = generateKeyPairSync("ec", {
		namedCurve: "P-256",
	});
	const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
	const pub = Buffer.concat([
		Buffer.from([4]),
		Buffer.from(jwk.x, "base64url"),
		Buffer.from(jwk.y, "base64url"),
	]);
	key = {
		private: privateKey,
		key_id: createHash("sha256")
			.update(pub)
			.digest()
			.subarray(0, 8)
			.toString("hex"),
	};
	const { code } = await phoneDevices.startPairing(deps);
	const paired = await phoneDevices.completePairing(deps, {
		code,
		device_name: "Bobby's iPhone",
		key_id: key.key_id,
		pub: pub.toString("base64"),
	});
	if (!("device_id" in paired)) throw new Error("the phone did not pair");
	deviceId = paired.device_id;
	secret = paired.secret;
});
afterEach(() => deps.close());

const PAYLOAD = canonicalJson({
	amount_minor: 50_000,
	currency: "CAD",
	to: "Pat Example",
});
async function propose(action: string, payload_text = PAYLOAD) {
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
async function phoneSignature(id: string): Promise<Buffer> {
	const row = await getApproval(deps, id);
	if (row === undefined) throw new Error("no row");
	const request = signedRequestOf(
		{
			id: row.id,
			payloadSha256: row.payload_sha256,
			summary: row.summary,
			tier: row.tier,
			nonce: row.nonce,
			expiresAt: row.expires_at,
		},
		deviceId,
	);
	return sign("sha256", Buffer.from(`${canonicalJson(request)}\napprove`), {
		key: key.private,
		dsaEncoding: "der",
	});
}

describe("unpairPhone at the Mac", () => {
	test("removes the phone through removeDevice: its secret and its id stop at once, audited by the Mac", async () => {
		expect(await unpairPhone(deps, "mac")).toMatchObject({ removed: true });
		expect(await phoneDevices.activeDevice(deps, deviceId)).toBeNull();
		expect(await phoneDevices.deviceBySecret(deps, secret)).toBeNull();
		const removed = (await deps.db.select().from(auditEvents)).filter(
			(r) => r.action === "owner_phone_removed",
		);
		expect(removed).toHaveLength(1);
		expect(removed[0]?.entityId).toBe(deviceId);
		expect(removed[0]?.data).toMatchObject({ by: "mac" });
	});

	test("voids the open tier-2 approvals (expired, phone_removed); tier 1 and tier 3 stay open", async () => {
		const pay = await propose("payment");
		const send = await propose("estimate_send");
		const book = await propose("book_appointment", "{}");
		const tiers = await propose("change_tiers", "{}");
		expect(await unpairPhone(deps, "mac")).toEqual({
			removed: true,
			voided: 2,
		});
		for (const id of [pay, send])
			expect(await getApproval(deps, id)).toMatchObject({
				state: "expired",
				decided_by: "system",
				result_code: "phone_removed",
			});
		expect((await getApproval(deps, book))?.state).toBe("open");
		expect((await getApproval(deps, tiers))?.state).toBe("open");
	});

	test("after it, the old phone's good signature approves nothing, and a spoken yes does not approve a voided one", async () => {
		const id = await propose("payment");
		const signature = await phoneSignature(id);
		await unpairPhone(deps, "mac");
		const byPhone = await decidePhoneApproval(deps, {
			approval_id: id,
			device_id: deviceId,
			decision: "approve",
			key_id: key.key_id,
			signature,
		});
		expect(byPhone.ok).toBe(false);
		const byVoice = await decideOwnerApproval(deps, {
			approval_id: id,
			shown_sha256: sha256Hex(PAYLOAD),
			answer: "approve",
			via: "owner_voice",
		});
		expect(byVoice.ok).toBe(false);
		expect((await getApproval(deps, id))?.state).not.toBe("approved");
	});

	test("no phone paired: removed false, nothing voided", async () => {
		await unpairPhone(deps, "mac");
		const id = await propose("payment");
		expect(await unpairPhone(deps, "mac")).toEqual({
			removed: false,
			voided: 0,
		});
		expect((await getApproval(deps, id))?.state).toBe("open");
	});
});
