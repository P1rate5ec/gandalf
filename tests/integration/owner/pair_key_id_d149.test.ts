// FROZEN (D-149 rule 2, the fingerprint; RED written by the test author). Implementers may not edit
// this file.
//
// D-149 rule 2: on a pairing the Mac shows the new key's fingerprint (`key_id`) and the phone shows
// the same, for Bobby to compare. `owner:pair` exits right after printing the code (the phone pairs
// later, through `owner:phone`), so the CHOICE pinned here: the server's pairing answer carries the
// `key_id` it stored (the phone shows that one, not merely what it sent), and the audit line of the
// pairing carries it too (the Mac's record). owner:pair's own words are pinned in
// tests/unit/owner_agent/pair_presence_d149.test.ts.
//
// The real phone app (buildPhoneApp, fastify inject) and the real completePairing on a migrated
// database (PGlite); the agent surface is a fake that does nothing.
//
// Interface assumed: POST /phone/pair's 200 answer is `{ device_id, secret, name, key_id }`
// (docs/phone/contract.md gains `key_id`); the audit action stays `owner_phone_paired` with
// `data.key_id`.
import { createHash, generateKeyPairSync } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { buildPhoneApp } from "../../../src/owner/phone/app.js";
import {
	completePairing,
	deviceBySecret,
	startPairing,
} from "../../../src/services/owner/phone_devices.js";
import {
	auditRows,
	createTestDeps,
	type TestDeps,
} from "../services/support.js";

const HOST = "nick-mac.example.ts.net";

let deps: TestDeps;
let app: FastifyInstance;

function surface() {
	return {
		off_reason: undefined,
		drivers: [],
		submit: async () => ({ ok: true as const, task_id: "t" }),
		stop: async () => true,
		endControl: () => undefined,
		control: async () => [],
		tasks: async () => [],
		task: async () => undefined,
		approvals: async () => [],
		questions: async () => [],
		decide: async () => ({ ok: true as const }),
		answer: async () => ({ ok: true as const }),
		events: async () => [],
		last_event_id: async () => 0,
		voice: {
			next: async () => undefined,
			spoken: () => false,
			heard: async () => "stale" as const,
		},
		close: async () => undefined,
	};
}

beforeEach(async () => {
	deps = await createTestDeps();
	app = buildPhoneApp(
		{
			deviceBySecret: (secret: string) => deviceBySecret(deps, secret),
			surface: surface(),
			pair: (input: Parameters<typeof completePairing>[1]) =>
				completePairing(deps, input),
		} as unknown as Parameters<typeof buildPhoneApp>[0],
		{ host: HOST },
	);
});
afterEach(async () => {
	await app.close();
	await deps.close();
});

function phoneKey() {
	const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
	const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
	const raw = Buffer.concat([
		Buffer.from([4]),
		Buffer.from(jwk.x, "base64url"),
		Buffer.from(jwk.y, "base64url"),
	]);
	return {
		pub: raw.toString("base64"),
		key_id: createHash("sha256")
			.update(raw)
			.digest()
			.subarray(0, 8)
			.toString("hex"),
	};
}

const pairOver = (body: object) =>
	app.inject({
		method: "POST",
		url: "/phone/pair",
		headers: { host: HOST },
		payload: body,
		remoteAddress: "127.0.0.1",
	});

describe("D-149 rule 2: the key's fingerprint is shown on both sides", () => {
	test("the pairing answer carries the key_id the server stored", async () => {
		const key = phoneKey();
		const { code } = await startPairing(deps);
		const res = await pairOver({
			code,
			device_name: "Bobby's iPhone",
			key_id: key.key_id,
			pub: key.pub,
		});
		expect(res.statusCode).toBe(200);
		const body = res.json() as Record<string, unknown>;
		expect(body.key_id).toBe(key.key_id);
		// The one stored for the device is the same one.
		const device = await deviceBySecret(deps, String(body.secret));
		expect(device?.key_id).toBe(key.key_id);
	});

	test("the pairing's audit line carries the same key_id (the Mac's record)", async () => {
		const key = phoneKey();
		const { code } = await startPairing(deps);
		const res = await pairOver({
			code,
			device_name: "Bobby's iPhone",
			key_id: key.key_id,
			pub: key.pub,
		});
		expect(res.statusCode).toBe(200);
		const rows = await auditRows(deps.db, "owner_phone_paired");
		expect(rows).toHaveLength(1);
		expect((rows[0]?.data as Record<string, unknown>)?.key_id).toBe(key.key_id);
	});

	test("control: a refused pairing answers no key_id", async () => {
		const key = phoneKey();
		const res = await pairOver({
			code: "fixture-pair-code-DDDDDDDDDDDDDDDDDDDDDD",
			device_name: "Bobby's iPhone",
			key_id: key.key_id,
			pub: key.pub,
		});
		expect(res.statusCode).toBe(409);
		expect((res.json() as Record<string, unknown>).key_id).toBeUndefined();
	});
});
