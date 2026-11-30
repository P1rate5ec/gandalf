import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { stringify } from "yaml";

/**
 * Model lifecycle CLI (P6a-2). Module under test (new): src/cli/model_lifecycle.ts.
 *
 * Pinned ctx: { readFile(path: string): string; now(): Date; stdout(s: string): void;
 * stderr(s: string): void }. readFile gets the path exactly as given: the defaults are the
 * repo-root-relative strings "config/models/lifecycle.yaml" and "config/models/regression_runs.yaml";
 * --lifecycle <path> and --runs <path> replace them. readFile throws when unreadable. run returns
 * the exit code (a number, or a promise of one): 0 ok (warnings allowed), 1 any fail, 2 unreadable
 * or invalid file or bad arguments (one stderr line, nothing on stdout).
 * Output lines: "FAIL <model> <reason>" and "WARN <model> <reason>", then one summary line.
 */

const load = () => import("../../../src/cli/model_lifecycle.js");

const root = resolve(import.meta.dirname, "../../..");
const NOW = new Date("2026-11-30T12:00:00Z");

interface Ctx {
	readFile(path: string): string;
	now(): Date;
	stdout(s: string): void;
	stderr(s: string): void;
}

function harness(files: Record<string, string>) {
	const out: string[] = [];
	const err: string[] = [];
	const reads: string[] = [];
	const ctx: Ctx = {
		readFile(path) {
			reads.push(path);
			const text = files[path];
			if (text === undefined) throw new Error(`ENOENT ${path}`);
			return text;
		},
		now: () => NOW,
		stdout: (s) => out.push(s),
		stderr: (s) => err.push(s),
	};
	return { ctx, out, err, reads };
}

const lines = (chunks: string[]) =>
	chunks
		.join("")
		.split("\n")
		.filter((l) => l !== "");

const LIFE = "config/models/lifecycle.yaml";
const RUNS = "config/models/regression_runs.yaml";

function lifecycleText(
	models: Record<string, unknown>,
	taken = "2026-11-20",
): string {
	return stringify({ taken, source: "test", models });
}
const entry = (over: Record<string, unknown> = {}) => ({
	use: "pinned",
	roles: ["owner"],
	retires_on: "2027-12-31",
	successor: null,
	...over,
});
const noRuns = stringify({ runs: [] });

describe("knownModelIds", () => {
	test("is sorted and unique", async () => {
		const { knownModelIds } = await load();
		const ids = knownModelIds();
		expect(ids.length).toBeGreaterThan(0);
		expect(ids).toEqual([...new Set(ids)].sort());
	});

	test("holds ids visible in the code", async () => {
		const { knownModelIds } = await load();
		const ids = knownModelIds();
		for (const id of [
			"claude-opus-5-5",
			"claude-sonnet-5-5",
			"claude-haiku-5-5",
			"claude-opus-5",
			"claude-opus-4-8",
		])
			expect(ids).toContain(id);
	});

	test("holds every capability-table id and every configured constant", async () => {
		const { knownModelIds } = await load();
		const ids = knownModelIds();
		const table = await import("../../../src/adapters/llm/anthropic_models.js");
		for (const id of table.knownModelIds()) expect(ids).toContain(id);
		const owner = await import("../../../src/cli/owner_models.js");
		expect(ids).toContain(owner.OWNER_MODEL);
		expect(ids).toContain(owner.OWNER_CHEAP_MODEL);
		const env = await import("../../../src/config/env.js");
		for (const id of Object.values(env.EVAL_DEFAULT_MODELS))
			expect(ids).toContain(id);
		const port = await import("../../../src/adapters/reply_judge/port.js");
		expect(ids).toContain(port.DEFAULT_REPLY_JUDGE_MODEL);
		expect(env.EVAL_DEFAULT_MODELS.judge).toBe("claude-opus-5-5");
	});
});

describe("run", () => {
	test("exit 0 with a summary line and no FAIL when everything is fine", async () => {
		const { run, knownModelIds } = await load();
		const models = Object.fromEntries(knownModelIds().map((m) => [m, entry()]));
		const h = harness({ [LIFE]: lifecycleText(models), [RUNS]: noRuns });
		expect(await run([], h.ctx)).toBe(0);
		expect(h.reads).toEqual(expect.arrayContaining([LIFE, RUNS]));
		const out = lines(h.out);
		expect(out.some((l) => l.startsWith("FAIL "))).toBe(false);
		expect(out.length).toBeGreaterThanOrEqual(1);
		expect(h.err).toEqual([]);
	});

	test("a warning alone exits 0 and prints WARN <model> <reason>", async () => {
		const { run, knownModelIds } = await load();
		const models: Record<string, unknown> = Object.fromEntries(
			knownModelIds().map((m) => [m, entry()]),
		);
		models["claude-extra-1"] = entry();
		const h = harness({ [LIFE]: lifecycleText(models), [RUNS]: noRuns });
		expect(await run([], h.ctx)).toBe(0);
		expect(lines(h.out)).toEqual(
			expect.arrayContaining([
				expect.stringMatching(/^WARN claude-extra-1 unknown_to_code: /),
			]),
		);
	});

	test("a missing model exits 1 and prints FAIL <model> <reason>, then a summary", async () => {
		const { run, knownModelIds } = await load();
		const [first, ...rest] = knownModelIds();
		const models = Object.fromEntries(rest.map((m) => [m, entry()]));
		const h = harness({ [LIFE]: lifecycleText(models), [RUNS]: noRuns });
		expect(await run([], h.ctx)).toBe(1);
		const out = lines(h.out);
		expect(
			out.some((l) => l.startsWith(`FAIL ${first} missing_from_lifecycle: `)),
		).toBe(true);
		expect(out.at(-1)).not.toMatch(/^(FAIL|WARN) /);
		expect(h.err).toEqual([]);
	});

	test("a retired model exits 1", async () => {
		const { run, knownModelIds } = await load();
		const ids = knownModelIds();
		const models = Object.fromEntries(
			ids.map((m, i) => [
				m,
				entry(i === 0 ? { retires_on: "2026-11-01" } : {}),
			]),
		);
		const h = harness({ [LIFE]: lifecycleText(models), [RUNS]: noRuns });
		expect(await run([], h.ctx)).toBe(1);
		expect(
			lines(h.out).some((l) => l.startsWith(`FAIL ${ids[0]} retired: `)),
		).toBe(true);
	});

	test("--lifecycle and --runs override the paths", async () => {
		const { run, knownModelIds } = await load();
		const models = Object.fromEntries(knownModelIds().map((m) => [m, entry()]));
		const h = harness({ "a.yaml": lifecycleText(models), "b.yaml": noRuns });
		expect(
			await run(["--lifecycle", "a.yaml", "--runs", "b.yaml"], h.ctx),
		).toBe(0);
		expect(h.reads.sort()).toEqual(["a.yaml", "b.yaml"]);
	});

	test("an unreadable lifecycle file exits 2 with one stderr line and no stdout", async () => {
		const { run } = await load();
		const h = harness({ [RUNS]: noRuns });
		expect(await run([], h.ctx)).toBe(2);
		expect(lines(h.err)).toHaveLength(1);
		expect(h.out).toEqual([]);
	});

	test("an unreadable runs file exits 2", async () => {
		const { run, knownModelIds } = await load();
		const models = Object.fromEntries(knownModelIds().map((m) => [m, entry()]));
		const h = harness({ [LIFE]: lifecycleText(models) });
		expect(await run([], h.ctx)).toBe(2);
		expect(lines(h.err)).toHaveLength(1);
		expect(h.out).toEqual([]);
	});

	test("an invalid file (unknown key) exits 2", async () => {
		const { run } = await load();
		const h = harness({
			[LIFE]: stringify({
				taken: "2026-11-20",
				source: "t",
				models: {},
				extra: 1,
			}),
			[RUNS]: noRuns,
		});
		expect(await run([], h.ctx)).toBe(2);
		expect(lines(h.err)).toHaveLength(1);
		expect(h.out).toEqual([]);
	});

	test("malformed yaml exits 2", async () => {
		const { run } = await load();
		const h = harness({ [LIFE]: "models: [unclosed", [RUNS]: noRuns });
		expect(await run([], h.ctx)).toBe(2);
		expect(lines(h.err)).toHaveLength(1);
	});

	test.each([[["--bogus"]], [["stray"]], [["--lifecycle"]], [["--runs"]]])(
		"bad arguments %j exit 2 without reading",
		async (argv) => {
			const { run } = await load();
			const h = harness({});
			expect(await run(argv, h.ctx)).toBe(2);
			expect(lines(h.err)).toHaveLength(1);
			expect(h.out).toEqual([]);
			expect(h.reads).toEqual([]);
		},
	);
});

describe("the committed files", () => {
	test("config/models/*.yaml pass with the real model ids on 2026-11-30", async () => {
		const { run } = await load();
		const out: string[] = [];
		const err: string[] = [];
		const code = await run([], {
			readFile: (p: string) => readFileSync(resolve(root, p), "utf8"),
			now: () => new Date("2026-11-30T00:00:00Z"),
			stdout: (s: string) => out.push(s),
			stderr: (s: string) => err.push(s),
		});
		expect({ code, out: out.join(""), err: err.join("") }).toMatchObject({
			code: 0,
			err: "",
		});
	});
});
