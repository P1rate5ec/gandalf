import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { runEvalCallersCli } from "../../../src/cli/eval_callers.js";
import { capture } from "../cli/support.js";

let out: string;
beforeEach(() => {
	out = mkdtempSync(join(tmpdir(), "eval-callers-"));
});
afterEach(() => {
	rmSync(out, { recursive: true, force: true });
});

describe("eval_callers CLI", () => {
	test("the whole scenario set passes with stand-ins over repeats, and the report is written", async () => {
		const c = capture();
		const code = await runEvalCallersCli({
			argv: ["--repeats", "2", "--out", out],
			env: {},
			...c.io,
		});
		const text = c.out.join("");
		expect(c.err.join("")).toBe("");
		expect(code, text).toBe(0);
		expect(text).toContain("stand-in");
		const report = JSON.parse(readFileSync(join(out, "latest.json"), "utf8"));
		expect(report.mode).toBe("stand-in");
		expect(report.repeats).toBe(2);
		expect(report.scenarios.length).toBeGreaterThanOrEqual(12);
		expect(report.overall.pass_rate).toBe(1);
		expect(report.overall.pass_all_rate).toBe(1);
		for (const s of report.scenarios) expect(s.runs).toHaveLength(2);
		expect(existsSync(join(out, "latest.md"))).toBe(true);
		// Hang guard for one run of 78 scenario conversations (39 x 2), each on a fresh embedded database (about 340 ms per boot: src/db/template.ts, via the simulator's runner).
	}, 600_000);

	test("a run that fails layer 1 fails the threshold and exits 1, naming the failure", async () => {
		const dir = join(out, "scenarios");
		mkdirSync(dir);
		const good = readFileSync(
			fileURLToPath(
				new URL(
					"../../../evals/scenarios/new_lead_cooperative.yaml",
					import.meta.url,
				),
			),
			"utf8",
		);
		writeFileSync(
			join(dir, "planted_failure.yaml"),
			good
				.replace("name: new_lead_cooperative", "name: planted_failure")
				.replace(/leads:\n {6}count: 1/, "leads:\n      count: 5"),
		);
		const c = capture();
		const code = await runEvalCallersCli({
			argv: ["--repeats", "1", "--scenarios-dir", dir, "--out", out],
			env: {},
			...c.io,
		});
		const text = c.out.join("");
		expect(code, text).toBe(1);
		expect(text).toContain("FAIL planted_failure");
		expect(text).toContain("records.leads: expected 5 row(s), got 1");
		expect(text).toContain("verdict: FAIL");
	});

	test("a judge threshold that holds exits 0", async () => {
		const c = capture();
		const code = await runEvalCallersCli({
			argv: [
				"--repeats",
				"1",
				"--scenario",
				"new_lead_cooperative",
				"--min-judge-rate",
				"1",
				"--out",
				out,
			],
			env: {},
			...c.io,
		});
		expect(code, c.out.join("")).toBe(0);
	});

	test("--live with no providers prints BLOCKED with what is missing and exits 3, running nothing", async () => {
		const c = capture();
		const code = await runEvalCallersCli({
			argv: ["--live", "--out", out],
			env: {},
			...c.io,
		});
		const text = c.out.join("");
		expect(code).toBe(3);
		expect(text).toContain("BLOCKED");
		expect(text).toContain("LLM_PROVIDER");
		expect(text).toMatch(/caller model/i);
		expect(existsSync(join(out, "latest.json"))).toBe(false);
	});

	test("--calibrate reports judge agreement with the labels", async () => {
		const c = capture();
		const code = await runEvalCallersCli({
			argv: ["--calibrate"],
			env: {},
			...c.io,
		});
		const text = c.out.join("");
		expect(code, text).toBe(0);
		expect(text).toMatch(/agreement/i);
		expect(text).toContain("premature_success");
		// F13: the judge's real identity and the labels' caveat sit next to the figure.
		expect(text).toContain("judge: scripted judge");
		expect(text).toMatch(/overall agreement[^\n]*\n[^\n]*CAVEAT/);
		expect(text).toContain(
			"written by the agent that wrote the scripted judge",
		);
	});

	test("an unknown scenario name is a usage error (exit 2)", async () => {
		const c = capture();
		const code = await runEvalCallersCli({
			argv: ["--scenario", "no_such_scenario", "--out", out],
			env: {},
			...c.io,
		});
		expect(code).toBe(2);
		expect(c.err.join("")).toContain("no_such_scenario");
	});
});
