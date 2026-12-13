// Pairing the owner's phone: the happy path, expiry, single use, lockout, unpairing.
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
	ownerAgentPhoneDevices,
	ownerAgentPhonePairingCodes,
} from "../../../src/db/schema.js";
import {
	codeDigest,
	createPairingCode,
	deviceByToken,
	LAST_SEEN_EVERY_MS,
	listDevices,
	PAIRING_CODE_MS,
	redeemPairingCode,
	revokeDevice,
	sha256Hex,
} from "../../../src/services/owner/phone_pairing.js";
import { createTestDeps, type TestDeps } from "../services/support.js";

const random = (n: number) => new Uint8Array(randomBytes(n));
const KEY = new Uint8Array(randomBytes(32));
let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps();
});
afterEach(async () => {
	await deps.close();
});

test("a code pairs a phone once; only digests are stored, the code's keyed", async () => {
	const { code, expires_at } = await createPairingCode(deps, random, KEY);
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
		KEY,
	);
	expect(paired.ok).toBe(true);
	if (!paired.ok) return;
	expect(paired.value.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
	const [device] = await deps.db.select().from(ownerAgentPhoneDevices);
	expect(device?.tokenSha256).toBe(sha256Hex(paired.value.token));
	const [stored] = await deps.db.select().from(ownerAgentPhonePairingCodes);
	// Review M1: HMAC-SHA256 under the owner's key, never the plain SHA-256 a reader could search.
	expect(stored?.codeSha256).toBe(codeDigest(KEY, code));
	expect(stored?.codeSha256).not.toBe(sha256Hex(code));
	expect(stored?.codeSha256).toMatch(/^[0-9a-f]{64}$/);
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
		KEY,
	);
	expect(again).toEqual({ ok: false, error: { code: "refused", why: "used" } });
});

test("a code expires after ten minutes", async () => {
	const { code } = await createPairingCode(deps, random, KEY);
	deps.clock.advance(PAIRING_CODE_MS);
	const late = await redeemPairingCode(
		deps,
		{ code, device_name: "p" },
		random,
		KEY,
	);
	expect(late).toEqual({
		ok: false,
		error: { code: "refused", why: "expired" },
	});
});

test("five wrong codes lock every open code", async () => {
	const { code } = await createPairingCode(deps, random, KEY);
	for (let i = 0; i < 5; i++) {
		const wrong = await redeemPairingCode(
			deps,
			{ code: "AAAAAAAA", device_name: "p" },
			random,
			KEY,
		);
		expect(wrong.ok).toBe(false);
	}
	const locked = await redeemPairingCode(
		deps,
		{ code, device_name: "p" },
		random,
		KEY,
	);
	expect(locked).toEqual({
		ok: false,
		error: { code: "refused", why: "locked" },
	});
	expect(await listDevices(deps)).toEqual([]);
	// A new code from Bobby works.
	const fresh = await createPairingCode(deps, random, KEY);
	expect(
		(
			await redeemPairingCode(
				deps,
				{ code: fresh.code, device_name: "p" },
				random,
				KEY,
			)
		).ok,
	).toBe(true);
});

test("four wrong codes do not lock", async () => {
	const { code } = await createPairingCode(deps, random, KEY);
	for (let i = 0; i < 4; i++)
		await redeemPairingCode(
			deps,
			{ code: "not a code", device_name: "p" },
			random,
			KEY,
		);
	expect(
		(await redeemPairingCode(deps, { code, device_name: "p" }, random, KEY)).ok,
	).toBe(true);
});

test("an unpaired phone's token stops working", async () => {
	const { code } = await createPairingCode(deps, random, KEY);
	const paired = await redeemPairingCode(
		deps,
		{ code, device_name: "p" },
		random,
		KEY,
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

// Review m5: a name that is not one is never a try at the code.
test("a bad device name is refused without counting toward the lockout", async () => {
	const { code } = await createPairingCode(deps, random, KEY);
	for (const device_name of ["x".repeat(61), "   ", "\u0007\u0008"])
		for (let i = 0; i < 5; i++)
			expect(
				await redeemPairingCode(deps, { code, device_name }, random, KEY),
			).toEqual({ ok: false, error: { code: "bad_name" } });
	const [row] = await deps.db.select().from(ownerAgentPhonePairingCodes);
	expect(row?.failedAttempts).toBe(0);
	expect(row?.lockedAt).toBeNull();
	expect(
		(
			await redeemPairingCode(
				deps,
				{ code, device_name: "y".repeat(60) },
				random,
				KEY,
			)
		).ok,
	).toBe(true);
});

// Review M1: without the owner's key nothing matches, and nothing is locked by trying.
test("without the pairing key no code pairs, and the tries do not count", async () => {
	const { code } = await createPairingCode(deps, random, KEY);
	for (let i = 0; i < 6; i++)
		expect(
			await redeemPairingCode(
				deps,
				{ code, device_name: "p" },
				random,
				undefined,
			),
		).toEqual({ ok: false, error: { code: "refused", why: "no_key" } });
	// Another key: the digest differs, so the code is simply wrong.
	const other = new Uint8Array(randomBytes(32));
	expect(codeDigest(other, code)).not.toBe(codeDigest(KEY, code));
	expect(
		await redeemPairingCode(deps, { code, device_name: "p" }, random, other),
	).toEqual({ ok: false, error: { code: "refused", why: "wrong" } });
	expect(
		(await redeemPairingCode(deps, { code, device_name: "p" }, random, KEY)).ok,
	).toBe(true);
	expect(() => codeDigest(new Uint8Array(16), code)).toThrow();
});

// Review n6: last_seen_at is written at most once a minute.
test("last seen is noted at most once a minute", async () => {
	const { code } = await createPairingCode(deps, random, KEY);
	const paired = await redeemPairingCode(
		deps,
		{ code, device_name: "p" },
		random,
		KEY,
	);
	if (!paired.ok) throw new Error("not paired");
	const seen = async () =>
		(await deps.db.select().from(ownerAgentPhoneDevices))[0]?.lastSeenAt;
	const first = deps.clock.now();
	expect((await deviceByToken(deps, paired.value.token))?.last_seen_at).toEqual(
		first,
	);
	expect(await seen()).toEqual(first);
	deps.clock.advance(LAST_SEEN_EVERY_MS - 1);
	expect((await deviceByToken(deps, paired.value.token))?.id).toBe(
		paired.value.device_id,
	);
	expect(await seen()).toEqual(first);
	deps.clock.advance(1);
	await deviceByToken(deps, paired.value.token);
	expect(await seen()).toEqual(deps.clock.now());
	// An unpaired phone is never seen again.
	await revokeDevice(deps, paired.value.device_id);
	deps.clock.advance(LAST_SEEN_EVERY_MS * 2);
	expect(await deviceByToken(deps, paired.value.token)).toBeUndefined();
	expect(await seen()).toEqual(
		new Date(deps.clock.now().getTime() - LAST_SEEN_EVERY_MS * 2),
	);
});
