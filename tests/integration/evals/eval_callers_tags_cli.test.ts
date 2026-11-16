import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { runEvalCallersCli } from "../../../src/cli/eval_callers.js";
import { loadScenarios } from "../../../src/evals/scenario_schema.js";
import { capture } from "../cli/support.js";

let out: string;
beforeEach(() => {
	out = mkdtempSync(join(tmpdir(), "eval-callers-tags-"));
});
afterEach(() => {
	rmSync(out, { recursive: true, force: true });
});

const scenarios = loadScenarios(
	fileURLToPath(new URL("../../../evals/scenarios", import.meta.url)),
);
const withTag = (tag: string) =>
	scenarios
		.filter((s) => s.tags.includes(tag as never))
		.map((s) => s.name)
		.sort();

describe("eval_callers --tag", () => {
	test("runs only the scenarios with the tag, and the summary counts runs per tag", async () => {
		const c = capture();
		const code = await runEvalCallersCli({
			argv: ["--tag", "card", "--repeats", "1", "--out", out],
			env: {},
			...c.io,
		});
		const text = c.out.join("");
		expect(code, text).toBe(0);
		const report = JSON.parse(readFileSync(join(out, "latest.json"), "utf8"));
		const ran = report.scenarios.map((s: { name: string }) => s.name).sort();
		expect(ran).toEqual(withTag("card"));
		expect(ran.length).toBeGreaterThan(0);
		expect(ran.length).toBeLessThan(scenarios.length);
		const md = readFileSync(join(out, "latest.md"), "utf8");
		expect(md).toContain("## Per-tag counts");
		expect(md).toMatch(/\| card \| \d+ \| \d+\/\d+ /);
	});

	test("two tags select every scenario with either tag", async () => {
		const c = capture();
		const code = await runEvalCallersCli({
			argv: [
				"--tag",
				"card",
				"--tag",
				"emergency",
				"--repeats",
				"1",
				"--out",
				out,
			],
			env: {},
			...c.io,
		});
		expect(code, c.out.join("")).toBe(0);
		const report = JSON.parse(readFileSync(join(out, "latest.json"), "utf8"));
		expect(
			report.scenarios.map((s: { name: string }) => s.name).sort(),
		).toEqual(
			[...new Set([...withTag("card"), ...withTag("emergency")])].sort(),
		);
	});

	test("--tag with --scenario keeps only named scenarios that carry the tag", async () => {
		const c = capture();
		const code = await runEvalCallersCli({
			argv: [
				"--tag",
				"card",
				"--scenario",
				"card_digits_spoken",
				"--scenario",
				"new_lead_cooperative",
				"--repeats",
				"1",
				"--out",
				out,
			],
			env: {},
			...c.io,
		});
		expect(code, c.out.join("")).toBe(0);
		const report = JSON.parse(readFileSync(join(out, "latest.json"), "utf8"));
		expect(report.scenarios.map((s: { name: string }) => s.name)).toEqual([
			"card_digits_spoken",
		]);
	});

	test("an unknown tag is a usage error (exit 2) that lists the known tags, running nothing", async () => {
		const c = capture();
		const code = await runEvalCallersCli({
			argv: ["--tag", "no_such_tag", "--out", out],
			env: {},
			...c.io,
		});
		expect(code).toBe(2);
		const err = c.err.join("");
		expect(err).toContain("no_such_tag");
		expect(err).toContain("callback");
		expect(c.out.join("")).toBe("");
	});

	test("a known tag that selects nothing (with --scenario) is a usage error (exit 2)", async () => {
		const c = capture();
		const code = await runEvalCallersCli({
			argv: [
				"--tag",
				"card",
				"--scenario",
				"new_lead_cooperative",
				"--out",
				out,
			],
			env: {},
			...c.io,
		});
		expect(code).toBe(2);
		expect(c.err.join("")).toMatch(/no scenario/);
	});
});
