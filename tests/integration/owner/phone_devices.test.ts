// FROZEN (plan 2026-11-30 owner phone app, Task 4; RED written by the test author). Implementers
// may not edit this file. Pairing and devices on a migrated database (PGlite, like every
// integration test; migration src/db/migrations/0020_phone_devices.sql per the coordinator's
// ruling). A pairing code is 128-bit, valid 600 s, single use; a device secret is 256-bit and shown
// once; only SHA-256 of either is stored; one phone at a time.
import { createHash, generateKeyPairSync } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	completePairing,
	deviceBySecret,
	removeDevice,
	startPairing,
} from "../../../src/services/owner/phone_devices.js";
import { createTestDeps, type TestDeps } from "../services/support.js";

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps();
});
afterEach(() => deps.close());

const sha256 = (text: string) =>
	createHash("sha256").update(text, "utf8").digest();

/** A fresh P-256 key as the phone sends it: the 65-byte X9.63 point, base64, and its key_id. */
function phoneKey() {
	const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
	const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
	const raw = Buffer.concat([
		Buffer.from([4]),
		Buffer.from(jwk.x, "base64url"),
		Buffer.from(jwk.y, "base64url"),
	]);
	return {
		raw,
		pub: raw.toString("base64"),
		key_id: createHash("sha256")
			.update(raw)
			.digest()
			.subarray(0, 8)
			.toString("hex"),
	};
}

async function pair(code: string, key = phoneKey()) {
	return completePairing(deps, {
		code,
		device_name: "Bobby's iPhone",
		key_id: key.key_id,
		pub: key.pub,
	});
}

const rows = async (table: string) =>
	(await deps.db.execute(sql.raw(`select * from ${table}`))).rows as Record<
		string,
		unknown
	>[];

/** Every way a stored value could spell a raw secret: text, and bytes as hex, base64 and UTF-8. */
function spellings(value: unknown): string[] {
	if (value === null || value === undefined) return [];
	if (value instanceof Uint8Array) {
		const b = Buffer.from(value);
		return [
			b.toString("hex"),
			b.toString("base64"),
			b.toString("base64url"),
			b.toString("utf8"),
			b.toString("latin1"),
		];
	}
	if (value instanceof Date) return [value.toISOString()];
	return [typeof value === "string" ? value : JSON.stringify(value)];
}
async function everythingStored(): Promise<string> {
	const all = [
		...(await rows("phone_pair_codes")),
		...(await rows("phone_devices")),
		...(await rows("audit_events")),
	];
	return all.flatMap((row) => Object.values(row).flatMap(spellings)).join("\n");
}

describe("a pairing code", () => {
	test("is 128-bit random, lasts 600 s by the server clock, and differs each time", async () => {
		const a = await startPairing(deps);
		const b = await startPairing(deps);
		expect(a.code).not.toBe(b.code);
		// 16 random bytes at least: 22 base64url characters or 32 hex.
		expect(a.code).toMatch(/^[A-Za-z0-9_-]{22,}$/);
		expect(a.expires_at.getTime() - deps.clock.now().getTime()).toBe(600_000);
		expect(a.qr_url).toContain(encodeURIComponent(a.code));
	});

	test("pairs a phone once; the answer holds the device id and a 256-bit secret", async () => {
		const { code } = await startPairing(deps);
		const done = await pair(code);
		expect(done).toMatchObject({ device_id: expect.any(String) });
		if (!("secret" in done)) throw new Error("not paired");
		expect(done.secret).toMatch(/^[A-Za-z0-9_-]{43,}$/);
		const device = await deviceBySecret(deps, done.secret);
		expect(device?.id).toBe(done.device_id);
	});

	test("works once: the same code again is `used`", async () => {
		const { code } = await startPairing(deps);
		const first = await pair(code);
		if (!("device_id" in first)) throw new Error("not paired");
		// Removed, so that `already_paired` cannot be the reason.
		await removeDevice(deps, first.device_id, "mac");
		expect(await pair(code)).toEqual({ refused: "used" });
	});

	test("after 600 s it is `expired` (server clock), and just before it still works", async () => {
		const late = await startPairing(deps);
		deps.clock.advance(600_001);
		expect(await pair(late.code)).toEqual({ refused: "expired" });
		const inTime = await startPairing(deps);
		deps.clock.advance(599_000);
		expect(await pair(inTime.code)).toMatchObject({
			device_id: expect.any(String),
		});
	});

	test("a wrong code is `bad_code` and does not burn the real one", async () => {
		const { code } = await startPairing(deps);
		expect(await pair(`${code}x`)).toEqual({ refused: "bad_code" });
		expect(await pair("A".repeat(22))).toEqual({ refused: "bad_code" });
		expect(await pair("")).toEqual({ refused: "bad_code" });
		expect(await pair(code)).toMatchObject({ device_id: expect.any(String) });
	});
});

describe("one phone at a time", () => {
	test("a second pairing while one phone is active is `already_paired`; after removal at the Mac it works", async () => {
		const first = await pair((await startPairing(deps)).code);
		if (!("device_id" in first)) throw new Error("not paired");
		const second = await startPairing(deps);
		expect(await pair(second.code)).toEqual({ refused: "already_paired" });
		await removeDevice(deps, first.device_id, "mac");
		const third = await startPairing(deps);
		expect(await pair(third.code)).toMatchObject({
			device_id: expect.any(String),
		});
	});

	test("a removed phone's secret finds no device; another secret finds none", async () => {
		const done = await pair((await startPairing(deps)).code);
		if (!("secret" in done)) throw new Error("not paired");
		expect(await deviceBySecret(deps, `${done.secret}x`)).toBeNull();
		expect(await deviceBySecret(deps, "")).toBeNull();
		await removeDevice(deps, done.device_id, "mac");
		expect(await deviceBySecret(deps, done.secret)).toBeNull();
	});
});

describe("the phone's key", () => {
	const bad = async (key: { pub: string; key_id: string }) => {
		const { code } = await startPairing(deps);
		return completePairing(deps, {
			code,
			device_name: "x",
			key_id: key.key_id,
			pub: key.pub,
		});
	};
	const keyId = (raw: Buffer) =>
		createHash("sha256").update(raw).digest().subarray(0, 8).toString("hex");

	test("must be a 65-byte X9.63 point starting 0x04 (`bad_key`)", async () => {
		const good = phoneKey();
		const short = good.raw.subarray(0, 64);
		expect(
			await bad({ pub: short.toString("base64"), key_id: keyId(short) }),
		).toEqual({ refused: "bad_key" });
		const compressed = Buffer.from(good.raw);
		compressed[0] = 0x02;
		expect(
			await bad({
				pub: compressed.toString("base64"),
				key_id: keyId(compressed),
			}),
		).toEqual({ refused: "bad_key" });
		const long = Buffer.concat([good.raw, Buffer.from([0])]);
		expect(
			await bad({ pub: long.toString("base64"), key_id: keyId(long) }),
		).toEqual({ refused: "bad_key" });
		expect(await bad({ pub: "not base64 !!", key_id: good.key_id })).toEqual({
			refused: "bad_key",
		});
	});

	test("must be a point on P-256 (`bad_key`)", async () => {
		const off = Buffer.alloc(65, 7);
		off[0] = 0x04;
		expect(
			await bad({ pub: off.toString("base64"), key_id: keyId(off) }),
		).toEqual({ refused: "bad_key" });
	});

	test("its key_id must be the first 8 bytes of SHA-256 of the point, as hex (`bad_key`)", async () => {
		const good = phoneKey();
		const other = phoneKey();
		expect(await bad({ pub: good.pub, key_id: other.key_id })).toEqual({
			refused: "bad_key",
		});
		expect(
			await bad({ pub: good.pub, key_id: good.key_id.toUpperCase() }),
		).toEqual({ refused: "bad_key" });
		expect(await bad({ pub: good.pub, key_id: "" })).toEqual({
			refused: "bad_key",
		});
		expect(await bad(good)).toMatchObject({ device_id: expect.any(String) });
	});

	test("the paired device keeps that key", async () => {
		const key = phoneKey();
		const done = await pair((await startPairing(deps)).code, key);
		if (!("secret" in done)) throw new Error("not paired");
		const device = await deviceBySecret(deps, done.secret);
		expect(device?.key_id).toBe(key.key_id);
		expect(Buffer.from(device?.pub ?? []).equals(key.raw)).toBe(true);
	});
});

describe("only hashes are stored", () => {
	test("phone_pair_codes holds SHA-256 of the code; phone_devices SHA-256 of the secret; neither raw value is anywhere in the database", async () => {
		const { code } = await startPairing(deps);
		const done = await pair(code);
		if (!("secret" in done)) throw new Error("not paired");
		const codes = await rows("phone_pair_codes");
		expect(codes).toHaveLength(1);
		expect(Buffer.from(codes[0]?.code_sha256 as Uint8Array)).toEqual(
			sha256(code),
		);
		const devices = await rows("phone_devices");
		expect(devices).toHaveLength(1);
		expect(Buffer.from(devices[0]?.secret_sha256 as Uint8Array)).toEqual(
			sha256(done.secret),
		);
		const stored = await everythingStored();
		expect(stored).not.toContain(code);
		expect(stored).not.toContain(done.secret);
	});

	test("the tables have the columns of the plan, and no column for a raw code or secret", async () => {
		const columns = async (table: string) =>
			(
				(
					await deps.db.execute(
						sql`select column_name from information_schema.columns where table_name = ${table} order by column_name`,
					)
				).rows as { column_name: string }[]
			).map((r) => r.column_name);
		expect(await columns("phone_devices")).toEqual(
			[
				"created_at",
				"id",
				"key_id",
				"name",
				"pub",
				"removed_at",
				"secret_sha256",
			].sort(),
		);
		expect(await columns("phone_pair_codes")).toEqual(
			["code_sha256", "expires_at", "used_at"].sort(),
		);
	});

	test("secret_sha256 is unique", async () => {
		const done = await pair((await startPairing(deps)).code);
		if (!("device_id" in done)) throw new Error("not paired");
		const [row] = await rows("phone_devices");
		await expect(
			deps.db.execute(
				sql`insert into phone_devices (id, name, secret_sha256, key_id, pub, created_at) values (${"00000000-0000-4000-8000-0000000000e9"}, ${"copy"}, ${row?.secret_sha256}, ${"k"}, ${row?.pub}, now())`,
			),
		).rejects.toThrow();
	});
});
