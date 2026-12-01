// FROZEN (plan 2026-11-30 owner phone app, Task 4; RED written by the test author). Implementers
// may not edit this file. `pnpm owner:pair`: only a person at a terminal starts a pairing (D-141,
// invariant 12), and the one-time code goes to that terminal and nowhere else: no file, no log.
// The database side (single use, expiry, hashes only) is tests/integration/owner/phone_devices.test.ts.
// AMENDED by the test author for D-148: the harness gives the new deps in the state that lets a
// pairing proceed (the computer-off flag present, no owner task running), so these stay the
// controls; the refusals and the flag hold are tests/unit/owner_agent/pair_mac_off.test.ts.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	type OwnerPairDeps,
	runOwnerPair,
} from "../../../src/cli/owner_pair.js";

const ROOT = join(import.meta.dirname, "../../..");
const CLI = join(ROOT, "src/cli/owner_pair.ts");

/** A fixture code: never a pairing code of a running instance. */
const CODE = "fixture-pair-code-AAAAAAAAAA";
const QR_URL = `nick://pair?v=1&c=${CODE}`;

function harness(isTty: boolean) {
	const out: string[] = [];
	let started = 0;
	const deps: OwnerPairDeps = {
		isTty,
		write: (text: string) => void out.push(text),
		computerOff: { isSet: () => true, set: () => {}, clear: () => {} },
		tasksRunning: async () => false,
		// D-149 rule 2 (amended by the test author): Bobby is present (pair_presence_d149.test.ts).
		presence: async () => true,
		start: async () => {
			started++;
			return {
				code: CODE,
				expires_at: new Date("2030-01-07T15:10:00.000Z"),
				qr_url: QR_URL,
			};
		},
	};
	return { deps, output: () => out.join(""), started: () => started };
}

describe("owner:pair refuses without a person at a terminal", () => {
	test("no TTY: exit 1, a refusal naming the terminal, and no pairing is started", async () => {
		const h = harness(false);
		expect(await runOwnerPair(h.deps)).toBe(1);
		expect(h.started()).toBe(0);
		expect(h.output()).toMatch(/terminal/i);
		expect(h.output()).not.toContain(CODE);
	});

	test("run as a command with its input and output piped (as an agent or a log would): refused before any database is opened", () => {
		const dir = mkdtempSync(join(tmpdir(), "nick-pair-"));
		try {
			const child = spawnSync(
				process.execPath,
				["--import", import.meta.resolve("tsx"), CLI],
				{
					cwd: dir,
					encoding: "utf8",
					input: "",
					timeout: 60_000,
					// No database: a refusal must come first, without one.
					env: {
						PATH: process.env.PATH ?? "",
						HOME: dir,
						NODE_ENV: "test",
					},
				},
			);
			expect(child.status).toBe(1);
			expect(`${child.stdout}${child.stderr}`).toMatch(
				/owner:pair.*terminal/is,
			);
			// It wrote nothing where it ran.
			expect(readdirSync(dir)).toEqual([]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("owner:pair at a terminal", () => {
	test("starts one pairing and shows it on the terminal only", async () => {
		const h = harness(true);
		expect(await runOwnerPair(h.deps)).toBe(0);
		expect(h.started()).toBe(1);
		// The QR (or the link it holds) is written to the terminal, through the one writer.
		expect(h.output().length).toBeGreaterThan(0);
		// It says how long the code lasts.
		expect(h.output()).toMatch(/10 minutes|600 s/);
	});
});

describe("the code goes nowhere but the terminal", () => {
	let source = "";
	beforeEach(() => {
		source = readFileSync(join(ROOT, "src/cli/owner_pair.ts"), "utf8");
	});
	afterEach(() => {
		source = "";
	});

	test("the command writes no file and uses no logger or console", () => {
		expect(source).not.toMatch(
			/\b(writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|openSync)\b/,
		);
		expect(source).not.toMatch(/\bconsole\./);
		expect(source).not.toMatch(/\bpino\b|adapters\/logging|recordAudit/);
	});

	test("the package script is `owner:pair`", () => {
		const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
		expect(pkg.scripts["owner:pair"]).toBe("tsx src/cli/owner_pair.ts");
	});
});
