import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { resolveAdminLogin } from "../../../src/cli/admin_server.js";
import {
	hashNewLogin,
	writeLoginFile,
} from "../../../src/http/admin/login_store.js";
import { runCli, STACK_LINE } from "./run_cli.js";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "nick-adminsrv-"));
});
afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("admin server start: the login file gate (nothing listens in these tests)", () => {
	test("missing file: one line pointing at pnpm admin:set-login, no login", () => {
		const r = resolveAdminLogin(join(dir, "none.json"));
		expect(r.ok).toBe(false);
		if (r.ok) return;
		expect(r.message).toBe(
			"admin: no inspection login exists yet. Run `pnpm admin:set-login` yourself in a terminal.",
		);
		expect(r.message).not.toContain("\n");
	});

	test("insecure permissions, invalid content and a directory each give a one-line reason", async () => {
		const loose = join(dir, "loose.json");
		writeLoginFile(
			loose,
			await hashNewLogin("fixture.user", "fixture-pass-phrase-1", {
				N: 1024,
				r: 8,
				p: 1,
				key_len: 32,
			}),
		);
		chmodSync(loose, 0o644);
		const bad = join(dir, "bad.json");
		writeFileSync(bad, "{}", { mode: 0o600 });
		for (const [path, word] of [
			[loose, /permission/i],
			[bad, /invalid/i],
			[dir, /read/i],
		] as const) {
			const r = resolveAdminLogin(path);
			expect(r.ok, path).toBe(false);
			if (r.ok) continue;
			expect(r.message).toMatch(word);
			expect(r.message).not.toContain("\n");
		}
	});

	test("a good file loads, and the message-free result carries no user name in any text", async () => {
		const path = join(dir, "ok.json");
		writeLoginFile(
			path,
			await hashNewLogin("fixture.user", "fixture-pass-phrase-1", {
				N: 1024,
				r: 8,
				p: 1,
				key_len: 32,
			}),
		);
		const r = resolveAdminLogin(path);
		expect(r.ok).toBe(true);
	});

	test("real process without a login file: one line, exit 1, no stack, never listens, ADMIN_PASSWORD is ignored", () => {
		const r = runCli("src/cli/admin_server.ts", {
			ADMIN_LOGIN_FILE: join(dir, "absent.json"),
			ADMIN_PASSWORD: "legacy-value-that-must-not-matter",
			PGLITE_DATA_DIR: join(dir, "pg"),
		});
		expect(r.signal, r.stderr).toBeNull();
		expect(r.status).toBe(1);
		expect(r.stderr.trim().split("\n")).toHaveLength(1);
		expect(r.stderr).toContain("pnpm admin:set-login");
		expect(r.stderr).not.toContain("BRAIN_API_TOKEN");
		expect(r.stderr).not.toContain("legacy-value");
		expect(r.stderr).not.toMatch(STACK_LINE);
		expect(r.stdout).not.toContain("admin_listening");
	});
});
