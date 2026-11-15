import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { resolveDataDir } from "../../../src/cli/open_database.js";
import { runCli, STACK_LINE } from "./run_cli.js";

const TOKEN = "t".repeat(32);

let scratch: string;
beforeEach(() => {
	scratch = mkdtempSync(join(tmpdir(), "nick-env-"));
});
afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

describe("per-command environment (real processes)", () => {
	test("brain with only BRAIN_API_TOKEN gets past env validation to the model-provider refusal", () => {
		const r = runCli("src/cli/brain_server.ts", {
			BRAIN_API_TOKEN: TOKEN,
			PGLITE_DATA_DIR: scratch,
		});
		expect(r.signal, r.stderr).toBeNull(); // it exited by itself; the kill is a hang guard
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("real model provider");
		expect(r.stderr).not.toMatch(STACK_LINE);
	});

	test("brain without BRAIN_API_TOKEN: one clean line naming it, exit 1, no stack", () => {
		const r = runCli("src/cli/brain_server.ts", { PGLITE_DATA_DIR: scratch });
		expect(r.signal, r.stderr).toBeNull();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("BRAIN_API_TOKEN");
		expect(r.stderr).not.toMatch(STACK_LINE);
		expect(r.stderr.trim().split("\n")).toHaveLength(1);
	});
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
			expect(r.signal, r.stderr).toBeNull();
			expect(r.status, r.stderr).toBe(0);
			expect(existsSync(join(cwd, "var", "pglite"))).toBe(true);
		} finally {
			rmSync(cwd, { recursive: true, force: true });
		}
	});
});
