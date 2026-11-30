// FROZEN (fix round 2, security review F2; D-147 rule 2, binding, amends D-146 rule 2). RED written by
// the test author; implementers may not edit this file. On a migrated database (PGlite), the real
// decision service and the real assistant surface.
//
// D-147 rule 2: D-146's spoken-yes fallback for tier 2 holds only while no phone has EVER been
// paired (no row in `phone_devices`, removed or not). After the first pairing, a tier-2 act with no
// active phone is done at the Mac (or after re-pairing), never by a spoken yes, so removing the
// phone is never a downgrade. The downgrade attack (F2): the agent runs `owner:unpair` (unpairPhone)
// by a spelling the word filter misses; every later tier-2 act must still refuse a spoken yes.
//
// Interfaces / codes assumed:
//   - decideOwnerApproval(..., via "owner_voice") on a tier-2 row with a removed phone and no active
//     one answers err({ code: "at_the_mac" }) (the existing DecisionError member: approve it at the
//     Mac, or pair a phone again); the row stays open and no approval audit is written.
//   - the assistant surface's voice desk does not read out a tier-2 row that a spoken yes cannot
//     approve (with a phone paired, M11, or after one was ever paired), and a yes to a row read out
//     before the pairing decides nothing (`not_decided`). The `at_the_mac` code is what the owner's
//     side is told (the decision's error code).
//   - with no row ever, nothing changes (control): approved, audit `phone_paired: false`.
import { createHash, generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { auditEvents } from "../../../src/db/schema.js";
import { canonicalJson } from "../../../src/domain/owner_agent/canonical.js";
import { createSurface } from "../../../src/owner/surface.js";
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
	unpairPhone,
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

async function propose(
	action = "payment",
	payload_text = PAYLOAD,
	tier?: 1 | 2,
): Promise<string> {
	const p = await proposeApproval(deps, {
		task_id: taskId,
		run_id: runId,
		tool_call_id: `c${++calls}`,
		action,
		payload_text,
		summary: "Refund $500.00 CAD to Pat Example",
		...(tier === undefined ? {} : { tier }),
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

describe("D-147 rule 2: once a phone has been paired, removing it is never a downgrade", () => {
	test("pair, then removeDevice: a spoken yes to a tier-2 act is at_the_mac and the approval stays open", async () => {
		const device = await pairPhone();
		await removeDevice(deps, device, "mac");
		const id = await propose();
		expect((await getApproval(deps, id))?.tier).toBe(2);
		expect(refusal(await voice(id))).toBe("at_the_mac");
		expect((await getApproval(deps, id))?.state).toBe("open");
		expect(await approvedAudit(id)).toBeUndefined();
	});

	test("the downgrade attack: pair, unpairPhone (what owner:unpair runs), then a spoken yes on a spend act is refused", async () => {
		await pairPhone();
		expect((await unpairPhone(deps, "mac")).removed).toBe(true);
		// The agent's next act: a click the judge rates spend, asked exactly at tier 2.
		const spend = await propose(
			"computer_act",
			canonicalJson({
				name: "click",
				screen: "s1",
				element: 'AXButton "Buy now"',
			}),
			2,
		);
		expect((await getApproval(deps, spend))?.tier).toBe(2);
		const r = await voice(
			spend,
			canonicalJson({
				name: "click",
				screen: "s1",
				element: 'AXButton "Buy now"',
			}),
		);
		expect(refusal(r)).toBe("at_the_mac");
		expect((await getApproval(deps, spend))?.state).toBe("open");
		expect(await approvedAudit(spend)).toBeUndefined();
	});

	test.each(["payment", "estimate_send", CONTROL_ACTION])(
		"after unpairPhone, %s (tier 2) is at_the_mac to a spoken yes",
		async (action) => {
			await pairPhone();
			await unpairPhone(deps, "mac");
			const id = await propose(action);
			expect(refusal(await voice(id))).toBe("at_the_mac");
			expect((await getApproval(deps, id))?.state).toBe("open");
		},
	);

	test("read out before any pairing, then a phone paired and removed before the yes: the yes approves nothing", async () => {
		const id = await propose();
		const surface = createSurface({ deps, drivers: [] });
		const asked = await surface.voice.next();
		expect(asked?.ref_id).toBe(id);
		expect(surface.voice.spoken(asked?.request_id ?? "")).toBe(true);
		// removeDevice (not unpairPhone) leaves the open row as it was, so only the rule decides.
		await removeDevice(deps, await pairPhone(), "mac");
		expect(await surface.voice.heard(asked?.request_id ?? "", "yes")).toBe(
			"not_decided",
		);
		expect((await getApproval(deps, id))?.state).toBe("open");
		expect(await approvedAudit(id)).toBeUndefined();
	});

	test("after unpairPhone the voice desk does not read out a tier-2 approval a spoken yes cannot approve", async () => {
		await pairPhone();
		await unpairPhone(deps, "mac");
		await propose();
		const surface = createSurface({ deps, drivers: [] });
		expect(await surface.voice.next()).toBeUndefined();
	});

	test("a spoken no is still possible after the phone was removed (control)", async () => {
		await pairPhone();
		await unpairPhone(deps, "mac");
		const id = await propose();
		const r = await decideOwnerApproval(deps, {
			approval_id: id,
			shown_sha256: sha256Hex(PAYLOAD),
			answer: "decline",
			via: "owner_voice",
		});
		expect(r).toEqual({ ok: true, value: { state: "declined" } });
	});

	test("re-paired after a removal: a spoken yes is needs_phone again (control)", async () => {
		await pairPhone();
		await unpairPhone(deps, "mac");
		await pairPhone();
		const id = await propose();
		expect(refusal(await voice(id))).toBe("needs_phone");
		expect((await getApproval(deps, id))?.state).toBe("open");
	});
});

describe("D-146 rule 2 kept while no phone was ever paired (controls)", () => {
	test("no row ever: a spoken yes approves tier 2 and the audit says phone_paired false", async () => {
		const id = await propose();
		expect(await voice(id)).toEqual({ ok: true, value: { state: "approved" } });
		expect((await approvedAudit(id))?.data).toMatchObject({
			via: "owner_voice",
			tier: 2,
			phone_paired: false,
		});
	});

	test("no row ever: the voice desk reads the tier-2 approval out", async () => {
		await propose();
		const surface = createSurface({ deps, drivers: [] });
		expect((await surface.voice.next())?.speak).toBeTruthy();
	});

	test("a phone paired: the voice desk does not read out tier 2 (kills M11)", async () => {
		await pairPhone();
		await propose();
		const surface = createSurface({ deps, drivers: [] });
		expect(await surface.voice.next()).toBeUndefined();
	});
});

describe("tier 1 takes a spoken yes whatever the phone (controls)", () => {
	const BOOK = canonicalJson({ contact_id: "x", starts_at: "2030-01-08" });

	test("a tier-1 act with a phone paired: a spoken yes approves it", async () => {
		await pairPhone();
		const id = await propose("book_appointment", BOOK);
		expect((await getApproval(deps, id))?.tier).toBe(1);
		expect(refusal(await voice(id, BOOK))).toBe("ok");
	});

	test("a tier-1 act after the phone was removed: a spoken yes approves it", async () => {
		await pairPhone();
		await unpairPhone(deps, "mac");
		const id = await propose("book_appointment", BOOK);
		expect(refusal(await voice(id, BOOK))).toBe("ok");
	});

	test("tier 3 stays at_the_mac (control)", async () => {
		await pairPhone();
		await unpairPhone(deps, "mac");
		const id = await propose("change_tiers", "{}");
		expect(refusal(await voice(id, "{}"))).toBe("at_the_mac");
	});
});
