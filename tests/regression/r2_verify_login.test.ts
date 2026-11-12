// Round-2 held-out (j): inspection login store. In-process only, temp files, fixture values,
// never a login for a running instance.
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { resolveAdminLogin } from "../../src/cli/admin_server.js";
import { runSetLogin } from "../../src/cli/admin_set_login.js";
import { hashNewLogin, readLoginFile, verifyLogin, writeLoginFile } from "../../src/http/admin/login_store.js";

const CHEAP = { N: 1024, r: 8, p: 1, key_len: 32 };
const U = "fixture.user";
const P = "fixture-pass-phrase-xyz";
const dirs: string[] = [];
const tmp = () => {
	const d = mkdtempSync(join(tmpdir(), "r2-login-"));
	dirs.push(d);
	return d;
};
afterEach(() => {
	while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true });
});
async function written() {
	const d = tmp();
	const path = join(d, "login.json");
	writeLoginFile(path, await hashNewLogin(U, P, CHEAP));
	return { d, path, json: JSON.parse(readFileSync(path, "utf8")) };
}

describe("login file tampering", () => {
	const mutations: [string, (j: Record<string, unknown>) => void][] = [
		["absurd N", (j) => { (j.params as Record<string, number>).N = 2 ** 30; }],
		["N not a power of two", (j) => { (j.params as Record<string, number>).N = 1000; }],
		["huge r", (j) => { (j.params as Record<string, number>).r = 1_000_000; }],
		["huge p", (j) => { (j.params as Record<string, number>).p = 1_000; }],
		["short key", (j) => { (j.params as Record<string, number>).key_len = 4; }],
		["hash length mismatch", (j) => { j.hash_b64 = Buffer.alloc(16).toString("base64"); }],
		["extra field", (j) => { j.admin = true; }],
		["kdf changed", (j) => { j.kdf = "none"; }],
		["username with space", (j) => { j.username = "a b c"; }],
		["non-base64 salt", (j) => { j.salt_b64 = "!!!!"; }],
		["version 2", (j) => { j.version = 2; }],
	];
	for (const [name, mutate] of mutations)
		test(`refused: ${name}`, async () => {
			const { path, json } = await written();
			mutate(json);
			writeFileSync(path, JSON.stringify(json), { mode: 0o600 });
			chmodSync(path, 0o600);
			const r = readLoginFile(path);
			expect(r.ok).toBe(false);
			const res = resolveAdminLogin(path);
			expect(res.ok).toBe(false);
		});
	test("mode 0644 refused", async () => {
		const { path } = await written();
		chmodSync(path, 0o644);
		expect(readLoginFile(path)).toEqual({ ok: false, reason: "insecure_permissions" });
	});
	test("symlinked file: record whether it is accepted", async () => {
		const { d, path } = await written();
		const link = join(d, "link.json");
		symlinkSync(path, link);
		// Report-only expectation: a symlink is NOT refused (openSync follows it).
		expect(readLoginFile(link).ok).toBe(true);
	});
	test("missing file: admin refuses with a fixed message", () => {
		const res = resolveAdminLogin(join(tmp(), "nope.json"));
		expect(res).toMatchObject({ ok: false });
	});
});

describe("verify", () => {
	test("right and wrong", async () => {
		const rec = await hashNewLogin(U, P, CHEAP);
		expect(await verifyLogin(rec, U, P)).toBe(true);
		expect(await verifyLogin(rec, U, `${P}x`)).toBe(false);
		expect(await verifyLogin(rec, "other.user", P)).toBe(false);
	});
	test("NFKC: full-width variant of the password is accepted (by design: normalize)", async () => {
		const rec = await hashNewLogin(U, P, CHEAP);
		const fw = [...P].map((c) => (/[a-z]/.test(c) ? String.fromCharCode(c.charCodeAt(0) + 0xfee0) : c)).join("");
		expect(await verifyLogin(rec, U, fw)).toBe(true);
	});
	test("wrong username takes the same derive path (time within 3x of a wrong password)", async () => {
		const rec = await hashNewLogin(U, P, { N: 2 ** 14, r: 8, p: 1, key_len: 32 });
		const time = async (u: string, p: string) => {
			const t0 = performance.now();
			for (let i = 0; i < 5; i++) await verifyLogin(rec, u, p);
			return performance.now() - t0;
		};
		const a = await time("nobody.here", "wrong-password-123");
		const b = await time(U, "wrong-password-123");
		expect(a / b).toBeGreaterThan(0.33);
		expect(a / b).toBeLessThan(3);
	});
});

describe("set-login CLI (injected prompts, temp path)", () => {
	const run = async (isTty: boolean, answers: string[], hidden: string[], path: string) => {
		const out: string[] = [];
		const code = await runSetLogin({
			isTty,
			loginPath: path,
			ask: async () => answers.shift() ?? "",
			askHidden: async () => hidden.shift() ?? "",
			write: (t) => out.push(t),
			cost: CHEAP,
		});
		return { code, out: out.join("") };
	};
	test("refuses without a TTY and writes nothing", async () => {
		const path = join(tmp(), "l.json");
		const r = await run(false, [U], [P, P], path);
		expect(r.code).toBe(1);
		expect(readLoginFile(path)).toEqual({ ok: false, reason: "missing" });
	});
	test("prints neither the password nor the hash nor the salt", async () => {
		const path = join(tmp(), "l.json");
		const r = await run(true, [U], [P, P], path);
		expect(r.code).toBe(0);
		const rec = JSON.parse(readFileSync(path, "utf8"));
		expect(r.out).not.toContain(P);
		expect(r.out).not.toContain(rec.hash_b64);
		expect(r.out).not.toContain(rec.salt_b64);
		expect(readFileSync(path, "utf8")).not.toContain(P);
	});
	test("existing file is not replaced without the word 'replace'", async () => {
		const path = join(tmp(), "l.json");
		await run(true, [U], [P, P], path);
		const before = readFileSync(path, "utf8");
		const r = await run(true, ["yes", "x.user"], [P, P], path);
		expect(r.code).toBe(1);
		expect(readFileSync(path, "utf8")).toBe(before);
	});
	test("weak values refused", async () => {
		const path = join(tmp(), "l.json");
		expect((await run(true, [U], ["short", "short"], path)).code).toBe(1);
		expect((await run(true, [U], ["aaaaaaaaaaaaaaaa", "aaaaaaaaaaaaaaaa"], path)).code).toBe(1);
		expect((await run(true, [U], [P, `${P}2`], path)).code).toBe(1);
	});
});
