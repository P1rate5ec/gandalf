// Pairing the owner's phone: the happy path, expiry, single use, lockout, unpairing.
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
	ownerAgentPhoneDevices,
	ownerAgentPhonePairingCodes,
} from "../../../src/db/schema.js";
import {
	createPairingCode,
	deviceByToken,
	listDevices,
	PAIRING_CODE_MS,
	redeemPairingCode,
	revokeDevice,
	sha256Hex,
} from "../../../src/services/owner/phone_pairing.js";
import { createTestDeps, type TestDeps } from "../services/support.js";

const random = (n: number) => new Uint8Array(randomBytes(n));
let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps();
});
afterEach(async () => {
	await deps.close();
});

test("a code pairs a phone once; only digests are stored", async () => {
	const { code, expires_at } = await createPairingCode(deps, random);
	expect(code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
	expect(expires_at.getTime() - deps.clock.now().getTime()).toBe(
		PAIRING_CODE_MS,
	);
	const paired = await redeemPairingCode(
		deps,
		{
			code: `${code.slice(0, 4)}-${code.slice(4).toLowerCase()}`,
			device_name: "Bobby's phone",
		},
		random,
	);
	expect(paired.ok).toBe(true);
	if (!paired.ok) return;
	expect(paired.value.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
	const [device] = await deps.db.select().from(ownerAgentPhoneDevices);
	expect(device?.tokenSha256).toBe(sha256Hex(paired.value.token));
	const [stored] = await deps.db.select().from(ownerAgentPhonePairingCodes);
	expect(stored?.codeSha256).toBe(sha256Hex(code));
	expect(JSON.stringify([device, stored])).not.toContain(paired.value.token);
	expect(JSON.stringify([device, stored])).not.toContain(code);
	expect((await deviceByToken(deps, paired.value.token))?.id).toBe(
		paired.value.device_id,
	);
	// Single use.
	const again = await redeemPairingCode(
		deps,
		{ code, device_name: "x" },
		random,
	);
	expect(again).toEqual({ ok: false, error: { code: "refused", why: "used" } });
});

test("a code expires after ten minutes", async () => {
	const { code } = await createPairingCode(deps, random);
	deps.clock.advance(PAIRING_CODE_MS);
	const late = await redeemPairingCode(
		deps,
		{ code, device_name: "p" },
		random,
	);
	expect(late).toEqual({
		ok: false,
		error: { code: "refused", why: "expired" },
	});
});

test("five wrong codes lock every open code", async () => {
	const { code } = await createPairingCode(deps, random);
	for (let i = 0; i < 5; i++) {
		const wrong = await redeemPairingCode(
			deps,
			{ code: "AAAAAAAA", device_name: "p" },
			random,
		);
		expect(wrong.ok).toBe(false);
	}
	const locked = await redeemPairingCode(
		deps,
		{ code, device_name: "p" },
		random,
	);
	expect(locked).toEqual({
		ok: false,
		error: { code: "refused", why: "locked" },
	});
	expect(await listDevices(deps)).toEqual([]);
	// A new code from Bobby works.
	const fresh = await createPairingCode(deps, random);
	expect(
		(
			await redeemPairingCode(
				deps,
				{ code: fresh.code, device_name: "p" },
				random,
			)
		).ok,
	).toBe(true);
});

test("four wrong codes do not lock", async () => {
	const { code } = await createPairingCode(deps, random);
	for (let i = 0; i < 4; i++)
		await redeemPairingCode(
			deps,
			{ code: "not a code", device_name: "p" },
			random,
		);
	expect(
		(await redeemPairingCode(deps, { code, device_name: "p" }, random)).ok,
	).toBe(true);
});

test("an unpaired phone's token stops working", async () => {
	const { code } = await createPairingCode(deps, random);
	const paired = await redeemPairingCode(
		deps,
		{ code, device_name: "p" },
		random,
	);
	if (!paired.ok) throw new Error("not paired");
	expect(await revokeDevice(deps, paired.value.device_id)).toEqual({
		ok: true,
		value: { device_id: paired.value.device_id },
	});
	expect(await deviceByToken(deps, paired.value.token)).toBeUndefined();
	expect((await revokeDevice(deps, paired.value.device_id)).ok).toBe(false);
	expect((await listDevices(deps))[0]?.revoked_at).not.toBeNull();
});
