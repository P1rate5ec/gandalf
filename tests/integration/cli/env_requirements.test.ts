import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { resolveDataDir } from "../../../src/cli/open_database.js";
import { runCli, STACK_LINE, startCliUntil } from "./run_cli.js";

const TOKEN = "t".repeat(32);
const PASSWORD = "p".repeat(16);

let scratch: string;
beforeEach(() => {
	scratch = mkdtempSync(join(tmpdir(), "nick-env-"));
});
afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

function freePort(): Promise<number> {
	return new Promise((resolve) => {
		const server = createServer();
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			const port = typeof address === "object" && address ? address.port : 0;
			server.close(() => resolve(port));
		});
	});
}

describe("per-command environment (real processes)", () => {
	test("brain with only BRAIN_API_TOKEN gets past env validation to the model-provider refusal", () => {
		const r = runCli("src/cli/brain_server.ts", {
			BRAIN_API_TOKEN: TOKEN,
			PGLITE_DATA_DIR: scratch,
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("real model provider");
		expect(r.stderr).not.toContain("ADMIN_PASSWORD");
		expect(r.stderr).not.toMatch(STACK_LINE);
	}, 60_000);

	test("brain without BRAIN_API_TOKEN: one clean line naming it, exit 1, no stack", () => {
		const r = runCli("src/cli/brain_server.ts", { PGLITE_DATA_DIR: scratch });
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("BRAIN_API_TOKEN");
		expect(r.stderr).not.toContain("ADMIN_PASSWORD");
		expect(r.stderr).not.toMatch(STACK_LINE);
		expect(r.stderr.trim().split("\n")).toHaveLength(1);
	}, 60_000);

	test("admin without ADMIN_PASSWORD: clean message, exit 1, no stack, never BRAIN_API_TOKEN", () => {
		const r = runCli("src/cli/admin_server.ts", { PGLITE_DATA_DIR: scratch });
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("ADMIN_PASSWORD");
		expect(r.stderr).not.toContain("BRAIN_API_TOKEN");
		expect(r.stderr).not.toMatch(STACK_LINE);
		expect(r.stderr.trim().split("\n")).toHaveLength(1);
	}, 60_000);

	test("a too-short admin password is rejected by name, never echoing its value", () => {
		const r = runCli("src/cli/admin_server.ts", {
			ADMIN_PASSWORD: "x7q",
			PGLITE_DATA_DIR: scratch,
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("ADMIN_PASSWORD");
		expect(r.stderr).not.toContain("x7q");
		expect(r.stderr).not.toMatch(STACK_LINE);
	}, 60_000);

	test("admin starts with ADMIN_PASSWORD alone (no BRAIN_API_TOKEN)", async () => {
		const port = await freePort();
		const r = await startCliUntil(
			"src/cli/admin_server.ts",
			{
				ADMIN_PASSWORD: PASSWORD,
				ADMIN_PORT: String(port),
				PGLITE_DATA_DIR: scratch,
			},
			"admin_listening",
		);
		expect(r.started, r.stderr).toBe(true);
		expect(r.stderr).not.toContain("BRAIN_API_TOKEN");
	}, 60_000);
});

describe("data directory resolution (one shared helper)", () => {
	test("empty string and unset both fall back to var/pglite", () => {
		expect(resolveDataDir({ PGLITE_DATA_DIR: "" })).toBe("var/pglite");
		expect(resolveDataDir({})).toBe("var/pglite");
		expect(resolveDataDir({ PGLITE_DATA_DIR: "/x/y" })).toBe("/x/y");
	});

	test("db:migrate treats an empty PGLITE_DATA_DIR like the other commands", () => {
		const cwd = mkdtempSync(join(tmpdir(), "nick-migrate-cwd-"));
		try {
			const r = runCli("src/db/migrate_cli.ts", { PGLITE_DATA_DIR: "" }, cwd);
			expect(r.status, r.stderr).toBe(0);
			expect(existsSync(join(cwd, "var", "pglite"))).toBe(true);
		} finally {
			rmSync(cwd, { recursive: true, force: true });
		}
	}, 60_000);
});
