// Wave 3, task 2a, fix round 2 (review T2A-15): `pnpm seed`, `pnpm spool:replay`,
// `pnpm retention:purge` and `pnpm contact:delete` read the business configuration BEFORE they
// open their database, so a file that cannot be loaded touches nothing: one line, exit 1, and no
// database directory is made.
//
// Each command's own top level runs in this process: its module is imported with
// process.argv[1] naming it, so runCli, the schema wrapper and main run for real, with the real
// loader and the real openDatabase on an embedded database in a temporary directory. Replaced
// (vi.mock): DEFAULT_BUSINESS_CONFIG_PATH (a file of the test's own); observed: process.exit and
// the two writes. `pnpm admin` has the same shape and the same change, and is not run here: it
// needs the inspection login that only Bobby creates.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";

const state = vi.hoisted(() => ({ configPath: "" }));

vi.mock("../../../src/config/business.js", async (original) => {
	const real =
		await original<typeof import("../../../src/config/business.js")>();
	return {
		...real,
		get DEFAULT_BUSINESS_CONFIG_PATH() {
			return state.configPath;
		},
	};
});

const SENTINEL = "SENTINEL-4165550199";
const BAD = `scheduling:\n  enabled: ${SENTINEL}\nbogus_key: ${SENTINEL}\n`;

const COMMANDS = [
	{ name: "seed", file: "seed.ts", args: [] },
	{ name: "spool:replay", file: "spool_replay.ts", args: [] },
	{ name: "retention:purge", file: "retention_purge.ts", args: [] },
	{ name: "contact:delete", file: "contact_delete.ts", args: [] },
] as const;

let root: string | undefined;
let runs = 0;
afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	if (root !== undefined) rmSync(root, { recursive: true, force: true });
	root = undefined;
});

/** Runs a command's own top level on a business configuration file holding `yaml`. */
async function runCommand(file: string, args: readonly string[], yaml: string) {
	root = mkdtempSync(join(tmpdir(), "nick-w3-2a-command-"));
	const data = join(root, "pglite");
	const spool = join(root, "spool");
	state.configPath = join(root, "business.yaml");
	writeFileSync(state.configPath, yaml);
	vi.stubEnv("PGLITE_DATA_DIR", data);
	vi.stubEnv("SPOOL_DIR", spool);
	vi.stubEnv("DATABASE_URL", "");
	vi.stubEnv("DATABASE_MIGRATE", "");
	vi.stubEnv("NODE_ENV", "test");
	const out: string[] = [];
	const err: string[] = [];
	const exits: unknown[] = [];
	const atExit: { data: boolean; spool: boolean }[] = [];
	const writer = (lines: string[]) => (text: unknown, done?: unknown) => {
		if (String(text) !== "") lines.push(String(text));
		if (typeof done === "function") done();
		return true;
	};
	vi.spyOn(process.stdout, "write").mockImplementation(writer(out) as never);
	vi.spyOn(process.stderr, "write").mockImplementation(writer(err) as never);
	vi.spyOn(process, "exit").mockImplementation(((code: unknown) => {
		exits.push(code);
		atExit.push({ data: existsSync(data), spool: existsSync(spool) });
		return undefined;
	}) as never);
	const entryUrl = new URL(`../../../src/cli/${file}`, import.meta.url).href;
	const argv = process.argv;
	const exitCodeBefore = process.exitCode;
	process.argv = [argv[0] as string, fileURLToPath(entryUrl), ...args];
	try {
		// A new query each time, so the entry's top level runs and every other module stays the
		// one instance a real process has.
		await import(/* @vite-ignore */ `${entryUrl}?run=${++runs}`);
	} finally {
		process.argv = argv;
		process.exitCode = exitCodeBefore ?? 0;
		vi.restoreAllMocks();
	}
	return { out, err, exits, atExit };
}

describe("W3 2a T2A-15: a bad business configuration stops a command before it opens its database", () => {
	test.each(COMMANDS)(
		"pnpm $name: the one line, exit 1, no database directory made, no value printed",
		async ({ name, file, args }) => {
			const run = await runCommand(file, args, BAD);
			expect(run.err).toEqual([
				`${name}: the business configuration file business.yaml is not valid, so the command did not start. Correct these settings in it: bogus_key, scheduling.enabled.\n`,
			]);
			expect(run.out).toEqual([]);
			expect(run.exits).toEqual([1]);
			expect(run.atExit).toEqual([{ data: false, spool: false }]);
		},
	);

	test("the admin server reads the configuration before it opens its database (by reading source; not run: it needs the login)", async () => {
		const { readFileSync } = await import("node:fs");
		const source = readFileSync(
			fileURLToPath(
				new URL("../../../src/cli/admin_server.ts", import.meta.url),
			),
			"utf8",
		);
		const load = source.indexOf(
			"loadBusinessConfig(DEFAULT_BUSINESS_CONFIG_PATH)",
		);
		const open = source.indexOf("await openDatabase(");
		expect(load).toBeGreaterThan(0);
		expect(open).toBeGreaterThan(load);
		expect(source.indexOf("loadBusinessConfig(", load + 1)).toBe(-1);
	});
});
