import { scrypt } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
	type AdminLogin,
	hashNewLogin,
	readLoginFile,
	SCRYPT_COST,
	validateLoginValues,
	verifyLogin,
	writeLoginFile,
} from "../../../src/http/admin/login_store.js";
import { expectErr } from "../../support/narrow.js";

// scrypt passes through unchanged; the spy records each derivation, so "the derivation ran"
// is counted, not inferred from how long verifyLogin took.
vi.mock("node:crypto", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:crypto")>();
	return { ...actual, scrypt: vi.fn(actual.scrypt) };
});
const scryptSpy = vi.mocked(scrypt);

// Fixture strings for in-memory records only; they are not a login for any running instance.
const USER = "fixture.user";
const PASS = "fixture-pass-phrase-1";
const FAST = { N: 1024, r: 8, p: 1, key_len: 32 } as const;

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "nick-login-"));
});
afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("cost parameters", () => {
	test("defaults are N=2^15, r=8, p=1, 32-byte key", () => {
		expect(SCRYPT_COST).toEqual({ N: 32768, r: 8, p: 1, key_len: 32 });
	});
});

describe("hash and verify matrix", () => {
	test("right pair true; wrong password, wrong user, both wrong false", async () => {
		const record = await hashNewLogin(USER, PASS, FAST);
		expect(await verifyLogin(record, USER, PASS)).toBe(true);
		expect(await verifyLogin(record, USER, `${PASS}x`)).toBe(false);
		expect(await verifyLogin(record, "other.user", PASS)).toBe(false);
		expect(await verifyLogin(record, "other.user", "nope")).toBe(false);
		expect(await verifyLogin(record, "", "")).toBe(false);
	});

	test("record shape: version 1, scrypt, 16-byte salt, random per hash, no plaintext", async () => {
		const a = await hashNewLogin(USER, PASS, FAST);
		const b = await hashNewLogin(USER, PASS, FAST);
		expect(a.version).toBe(1);
		expect(a.kdf).toBe("scrypt");
		expect(Buffer.from(a.salt_b64, "base64")).toHaveLength(16);
		expect(a.salt_b64).not.toBe(b.salt_b64);
		expect(a.hash_b64).not.toBe(b.hash_b64);
		expect(JSON.stringify(a)).not.toContain(PASS);
		expect(Number.isNaN(Date.parse(a.created_at_utc))).toBe(false);
	});

	test("the derivation runs even when the user name is wrong", async () => {
		const record = await hashNewLogin(USER, PASS, {
			N: 2 ** 14,
			r: 8,
			p: 1,
			key_len: 32,
		});
		const salt = Buffer.from(record.salt_b64, "base64");
		const derivationsFor = async (user: string) => {
			scryptSpy.mockClear();
			expect(await verifyLogin(record, user, "zzz")).toBe(false);
			return scryptSpy.mock.calls.map(
				([password, usedSalt, keyLen, options]) => ({
					password,
					salt: Buffer.from(usedSalt as Buffer).equals(salt),
					keyLen,
					N: (options as { N?: number }).N,
				}),
			);
		};
		// The same full-cost derivation, with the stored salt and parameters, whoever the user.
		const expected = [{ password: "zzz", salt: true, keyLen: 32, N: 2 ** 14 }];
		expect(await derivationsFor(USER)).toEqual(expected);
		expect(await derivationsFor("nobody")).toEqual(expected);
	});

	test("absurd stored parameters are refused, not computed", async () => {
		const record = await hashNewLogin(USER, PASS, FAST);
		const hostile: AdminLogin = {
			...record,
			params: { N: 2 ** 30, r: 8, p: 1, key_len: 32 },
		};
		await expect(verifyLogin(hostile, USER, PASS)).resolves.toBe(false);
	});
});

describe("value rules", () => {
	test("accepts a 3-char user and 12-char password", () => {
		expect(validateLoginValues("abc", "twelve-chars")).toBeUndefined();
	});
	test("rejects bad user names", () => {
		for (const u of [
			"ab",
			"a".repeat(65),
			"has space",
			"semi;colon",
			"é-user",
		]) {
			expect(validateLoginValues(u, "twelve-chars-ok"), u).toMatch(/user/i);
		}
	});
	test("rejects weak passwords", () => {
		expect(validateLoginValues("someone", "short-one")).toMatch(/12/);
		expect(validateLoginValues("same-as-user-1", "same-as-user-1")).toMatch(
			/user name/i,
		);
		expect(validateLoginValues("someone", "aaaaaaaaaaaaaaaa")).toMatch(
			/one character/i,
		);
	});
});

describe("login file", () => {
	test("round trip with mode 0600 and a 0700 parent, no temp files left", async () => {
		const path = join(dir, "nested", "admin_login.json");
		const record = await hashNewLogin(USER, PASS, FAST);
		writeLoginFile(path, record);
		expect(statSync(path).mode & 0o777).toBe(0o600);
		expect(statSync(join(dir, "nested")).mode & 0o777).toBe(0o700);
		expect(readdirSync(join(dir, "nested"))).toEqual(["admin_login.json"]);
		const read = readLoginFile(path);
		expect(read).toEqual({ ok: true, login: record });
	});

	test("missing", () => {
		expect(readLoginFile(join(dir, "none.json"))).toEqual({
			ok: false,
			reason: "missing",
		});
	});

	test("group- or world-readable file is refused", async () => {
		const path = join(dir, "l.json");
		writeLoginFile(path, await hashNewLogin(USER, PASS, FAST));
		for (const mode of [0o640, 0o604, 0o644, 0o660]) {
			chmodSync(path, mode);
			expect(readLoginFile(path), mode.toString(8)).toEqual({
				ok: false,
				reason: "insecure_permissions",
			});
		}
	});

	test("a directory in the place of the file is unreadable", () => {
		const result = readLoginFile(dir);
		expect(["unreadable", "invalid"]).toContain(expectErr(result).reason);
	});

	test("tampered files are invalid", async () => {
		const good = await hashNewLogin(USER, PASS, FAST);
		const variants: unknown[] = [
			"not json at all",
			{ ...good, version: 2 },
			{ ...good, kdf: "md5" },
			{ ...good, extra: true },
			{ ...good, params: { N: 2 ** 30, r: 8, p: 1, key_len: 32 } },
			{ ...good, params: { N: 1000, r: 8, p: 1, key_len: 32 } },
			{ ...good, params: { ...good.params, p: 0 } },
			{ ...good, username: "x" },
			{ ...good, salt_b64: "***" },
			{ ...good, created_at_utc: "yesterday" },
			{ ...good, salt_b64: Buffer.alloc(4).toString("base64") },
		];
		const { hash_b64: _h, ...missingHash } = good;
		variants.push(missingHash);
		let i = 0;
		for (const v of variants) {
			const path = join(dir, `t${++i}.json`);
			writeFileSync(path, typeof v === "string" ? v : JSON.stringify(v), {
				mode: 0o600,
			});
			expect(readLoginFile(path), `variant ${i}`).toEqual({
				ok: false,
				reason: "invalid",
			});
		}
		expect(existsSync(join(dir, "t1.json"))).toBe(true);
	});
});
