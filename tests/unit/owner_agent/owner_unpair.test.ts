// FROZEN (security review of the owner phone server, MINOR-2; RED written by the test author).
// Implementers may not edit this file. `pnpm owner:unpair` (src/cli/owner_unpair.ts): Bobby removes
// the paired phone at this Mac's terminal (the contract's "removed at the Mac"). Like owner:pair, it
// refuses before any database is opened when stdin or stdout is not a terminal (an agent, a pipe, a
// log). At a terminal it calls the service once (unpairPhone: removeDevice plus voiding the open
// approvals that waited on the phone) and says what it did.
//
// Interface assumed (mirrors runOwnerPair):
//   runOwnerUnpair(deps: { isTty: boolean; write(text: string): void;
//                          unpair(): Promise<{ removed: boolean; voided: number }> }): Promise<number>
// AMENDED by the test author for D-148: the deps grow `computerOff` and `tasksRunning`; this harness
// gives them in the state that lets an unpairing proceed (flag present, no owner task running), so
// these stay the controls; the refusals and the flag hold are tests/unit/owner_agent/pair_mac_off.test.ts.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const ROOT = join(import.meta.dirname, "../../..");
const CLI = join(ROOT, "src/cli/owner_unpair.ts");

interface UnpairDeps {
	isTty: boolean;
	write(text: string): void;
	unpair(): Promise<{ removed: boolean; voided: number }>;
	computerOff?: { isSet(): boolean; set(): void; clear(): void };
	tasksRunning?: () => Promise<boolean>;
	presence?: () => Promise<boolean>;
}
async function runOwnerUnpair(deps: UnpairDeps): Promise<number> {
	const module = (await import("../../../src/cli/owner_unpair.js")) as {
		runOwnerUnpair?: (deps: UnpairDeps) => Promise<number>;
	};
	if (typeof module.runOwnerUnpair !== "function")
		throw new Error("src/cli/owner_unpair.ts exports no runOwnerUnpair");
	return module.runOwnerUnpair(deps);
}

function harness(
	isTty: boolean,
	answer: { removed: boolean; voided: number } = { removed: true, voided: 2 },
) {
	const out: string[] = [];
	let calls = 0;
	const deps: UnpairDeps = {
		isTty,
		write: (text) => void out.push(text),
		computerOff: { isSet: () => true, set: () => {}, clear: () => {} },
		tasksRunning: async () => false,
		// D-149 rule 2 (amended by the test author): Bobby is present (pair_presence_d149.test.ts).
		presence: async () => true,
		unpair: async () => {
			calls++;
			return answer;
		},
	};
	return { deps, output: () => out.join(""), calls: () => calls };
}

describe("owner:unpair refuses without a person at a terminal", () => {
	test("no TTY: exit 1, a refusal naming the terminal, and nothing is removed", async () => {
		const h = harness(false);
		expect(await runOwnerUnpair(h.deps)).toBe(1);
		expect(h.calls()).toBe(0);
		expect(h.output()).toMatch(/terminal/i);
	});

	test("run as a command with its input and output piped: refused before any database is opened", () => {
		const dir = mkdtempSync(join(tmpdir(), "nick-unpair-"));
		try {
			const child = spawnSync(
				process.execPath,
				["--import", import.meta.resolve("tsx"), CLI],
				{
					cwd: dir,
					encoding: "utf8",
					input: "",
					timeout: 60_000,
					// No database: the refusal must come first, without one.
					env: {
						PATH: process.env.PATH ?? "",
						HOME: dir,
						NODE_ENV: "test",
					},
				},
			);
			expect(child.status).toBe(1);
			expect(`${child.stdout}${child.stderr}`).toMatch(
				/owner:unpair.*terminal/is,
			);
			expect(readdirSync(dir)).toEqual([]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("owner:unpair at a terminal", () => {
	test("removes the phone once, exit 0, and says how many open approvals it voided", async () => {
		const h = harness(true);
		expect(await runOwnerUnpair(h.deps)).toBe(0);
		expect(h.calls()).toBe(1);
		expect(h.output()).toMatch(/removed/i);
		expect(h.output()).toMatch(/\b2\b/);
	});

	test("no phone paired: says so", async () => {
		const h = harness(true, { removed: false, voided: 0 });
		await runOwnerUnpair(h.deps);
		expect(h.calls()).toBe(1);
		expect(h.output()).toMatch(/no phone/i);
	});

	test("the package script is `owner:unpair`", () => {
		const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
		expect(pkg.scripts["owner:unpair"]).toBe("tsx src/cli/owner_unpair.ts");
	});
});
