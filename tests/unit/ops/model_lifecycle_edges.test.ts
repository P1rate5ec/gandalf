import { spawnSync } from "node:child_process";
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmdirSync,
	statSync,
	symlinkSync,
	unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

/**
 * P6a-EDGES: edge cases of the model lifecycle check (9df3584 src/ops/model_lifecycle.ts,
 * 4bede41 config/models/*.yaml, 3f3cfcf src/cli/model_lifecycle.ts, 6f1daee the CI step).
 * Each test in sections 1 to 5 fails today on a real gap. Section 6 holds guards that pass today
 * and keep them closed.
 *
 * Probed and found sound (not pinned again here): leap days (2027-02-29 refused, 2028-02-29
 * kept); 60 vs 61 days across a month end (UTC calendar days); a run_on after today is not
 * counted; now in any time zone is read as UTC; duplicate keys, a second document, YAML 1.1
 * timestamps and merge keys (<<) are all refused; a timestamp where a date belongs is refused;
 * a successor that is already retired fails on its own entry; a non-zero exit through pnpm.
 */

const loadCheck = () => import("../../../src/ops/model_lifecycle.js");

const root = fileURLToPath(new URL("../../../", import.meta.url));
const NOW = new Date("2026-11-30T12:00:00Z");
const SOON = "2027-01-10"; // 41 days after NOW
const SOONER = "2027-01-05"; // 36 days after NOW
const FAR = "2028-06-01";

interface Entry {
	use: "pinned" | "fallback";
	roles: string[];
	retires_on: string | null;
	successor: string | null;
}
const entry = (over: Partial<Entry> = {}): Entry => ({
	use: "pinned",
	roles: [],
	retires_on: null,
	successor: null,
	...over,
});
/** JSON is YAML: the parser sees exactly these values. */
const lifecycleText = (
	models: Record<string, Entry>,
	taken = "2026-11-30",
): string => JSON.stringify({ taken, source: "edge tests", models });
const run = (model: string, passed: boolean, run_on: string) => ({
	model,
	release_unit: "0123456789abcdef",
	passed,
	run_on,
	report_sha256: "a".repeat(64),
});
const runsText = (runs: unknown[]): string => JSON.stringify({ runs });

async function check(
	models: Record<string, Entry>,
	runs: unknown[] = [],
	opts: { taken?: string; known?: string[] } = {},
) {
	const { parseLifecycle, parseRegressionRuns, checkLifecycle } =
		await loadCheck();
	return checkLifecycle(
		parseLifecycle(lifecycleText(models, opts.taken)),
		parseRegressionRuns(runsText(runs)),
		opts.known ?? Object.keys(models),
		NOW,
	);
}
const failsOn = (
	result: { findings: { model: string; level: string }[] },
	model: string,
) => result.findings.some((f) => f.model === model && f.level === "fail");

describe("1. a successor chain that leads nowhere fails (important)", () => {
	test("a model that names itself as successor fails, even with a passing run of itself", async () => {
		// Today: ok, no findings. It bypasses the pinned rule that a run of the retiring model
		// itself does not clear it (model_lifecycle.test.ts, section 2).
		const result = await check(
			{ a: entry({ retires_on: SOON, successor: "a" }) },
			[run("a", true, "2026-11-01")],
		);
		expect(result.ok).toBe(false);
		expect(failsOn(result, "a")).toBe(true);
	});

	test("a model that names itself, far from retirement, fails too (as an unlisted successor does)", async () => {
		const result = await check({
			a: entry({ retires_on: FAR, successor: "a" }),
		});
		expect(failsOn(result, "a")).toBe(true);
	});

	test("two models that name each other fail, even when both have passing runs", async () => {
		// Today: ok, no findings: A moves to B, B moves to A, and both retire.
		const result = await check(
			{
				a: entry({ retires_on: SOON, successor: "b" }),
				b: entry({ retires_on: "2027-01-20", successor: "a" }),
			},
			[run("a", true, "2026-11-01"), run("b", true, "2026-11-01")],
		);
		expect(result.ok).toBe(false);
	});

	test("a longer cycle fails even when every retirement is far away", async () => {
		const result = await check({
			a: entry({ retires_on: FAR, successor: "b" }),
			b: entry({ retires_on: FAR, successor: "c" }),
			c: entry({ retires_on: FAR, successor: "a" }),
		});
		expect(result.ok).toBe(false);
	});
});

describe("2. the latest run of the successor decides (important)", () => {
	test("a passing run followed by a later failing run does not clear the retiring model", async () => {
		// Today: ok. The later run shows the successor no longer passes.
		const result = await check(
			{ a: entry({ retires_on: SOON, successor: "b" }), b: entry() },
			[run("b", true, "2026-10-01"), run("b", false, "2026-11-20")],
		);
		expect(result.ok).toBe(false);
		expect(failsOn(result, "a")).toBe(true);
	});
});

describe("3. the real entry point never fails open (important)", () => {
	test("run through a symlinked path, the command still checks: a missing file exits 2, not 0 with nothing done", () => {
		// Today: exit 0 and no output. isDirectRun compares argv[1] with import.meta.url without
		// resolving links, so main never runs and the CI step passes having checked nothing.
		// (macOS's /tmp and /var are such links; so is any symlinked checkout.)
		const dir = mkdtempSync(join(tmpdir(), "p6a-edges-"));
		const link = join(dir, "repo");
		symlinkSync(root, link);
		try {
			const result = spawnSync(
				join(root, "node_modules/.bin/tsx"),
				[
					join(link, "src/cli/model_lifecycle.ts"),
					"--lifecycle",
					join(dir, "missing.yaml"),
				],
				{ cwd: root, encoding: "utf8", timeout: 60_000 },
			);
			expect(result.status).toBe(2);
			expect(result.stderr).toMatch(/^models:lifecycle: /);
		} finally {
			unlinkSync(link);
			rmdirSync(dir);
		}
	});
});

describe("4. a successor must outlive the model it replaces (medium)", () => {
	test.each([
		["retires before it", SOONER],
		["retires the same day", SOON],
	])(
		"a successor that %s fails the retiring model, even with passing runs down the chain",
		async (_label, successorRetires) => {
			// Today: ok. A moves to B, which is gone first; the run on B proves nothing lasting.
			const result = await check(
				{
					a: entry({ retires_on: SOON, successor: "b" }),
					b: entry({ retires_on: successorRetires, successor: "c" }),
					c: entry(),
				},
				[run("b", true, "2026-11-01"), run("c", true, "2026-11-01")],
			);
			expect(failsOn(result, "a")).toBe(true);
		},
	);
});

describe("5. honest facts (low)", () => {
	test("provider facts dated after today are flagged on the file", async () => {
		// Today: nothing. A taken date in the future (a typo, 2027 for 2026) never goes stale.
		const result = await check({ a: entry() }, [], { taken: "2027-06-01" });
		expect(result.findings.some((f) => f.model === "*")).toBe(true);
	});

	test.each([
		["a space inside", "claude sonnet-5-5"],
		["a trailing space", "claude-sonnet-5-5 "],
		["a leading tab", "\tclaude-sonnet-5-5"],
	])(
		"a model id with whitespace (%s) is refused, as the module's strict shape promises",
		async (_label, id) => {
			const { parseLifecycle, parseRegressionRuns } = await loadCheck();
			expect(() => parseLifecycle(lifecycleText({ [id]: entry() }))).toThrow();
			expect(() =>
				parseLifecycle(
					lifecycleText({ ok: entry({ successor: id }), [id.trim()]: entry() }),
				),
			).toThrow();
			expect(() =>
				parseRegressionRuns(runsText([run(id, true, "2026-11-01")])),
			).toThrow();
		},
	);

	test("with no model holding the receptionist role, the command says so on every run (ruling P6a-R2)", async () => {
		// The receptionist's model is LLM_MODEL with no default (src/config/env.ts), so the code
		// cannot know it and CI cannot fail on its retirement until Bobby names the production
		// receptionist model in config/models/lifecycle.yaml. Until then the command warns, every
		// run, instead of staying silent; it does not fail (nothing to fail on yet).
		const { run } = await import("../../../src/cli/model_lifecycle.js");
		const out: string[] = [];
		const err: string[] = [];
		const code = await run([], {
			readFile: (path: string) => readFileSync(join(root, path), "utf8"),
			now: () => new Date("2026-11-30T12:00:00Z"),
			stdout: (s: string) => out.push(s),
			stderr: (s: string) => err.push(s),
		});
		expect(code).toBe(0);
		expect(out.join("")).toMatch(/^WARN \* receptionist_not_pinned: /m);
	});
});

/** Every .ts file under a folder. */
function sources(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory()
			? sources(path)
			: path.endsWith(".ts")
				? [path]
				: [];
	});
}

describe("6. guards (pass today)", () => {
	test("every claude- id written in code (not in a comment) is one knownModelIds returns", async () => {
		// resale_devices.ts and testdrive.ts write their defaults as literals, not through the
		// constants knownModelIds reads; this keeps a new literal from slipping past the check.
		const { knownModelIds } = await import(
			"../../../src/cli/model_lifecycle.js"
		);
		const known = new Set(knownModelIds());
		const unknown: string[] = [];
		for (const file of sources(join(root, "src")))
			for (const line of readFileSync(file, "utf8").split("\n")) {
				const code = line.trim();
				if (code.startsWith("*") || code.startsWith("//")) continue;
				for (const m of code.matchAll(/["'`](claude-[a-z0-9.-]+)["'`]/g))
					if (!known.has(m[1] ?? ""))
						unknown.push(`${file.slice(root.length)}: ${m[1]}`);
			}
		expect(unknown).toEqual([]);
	});

	test("the committed roles match the code's constants, and each is a pinned entry", async () => {
		const { parseLifecycle } = await loadCheck();
		const { OWNER_MODEL, OWNER_CHEAP_MODEL } = await import(
			"../../../src/cli/owner_models.js"
		);
		const { EVAL_DEFAULT_MODELS } = await import("../../../src/config/env.js");
		const { DEFAULT_REPLY_JUDGE_MODEL } = await import(
			"../../../src/adapters/reply_judge/port.js"
		);
		const lifecycle = parseLifecycle(
			readFileSync(join(root, "config/models/lifecycle.yaml"), "utf8"),
		);
		const holders = (role: string) =>
			Object.entries(lifecycle.models)
				.filter(([, e]) => e.roles.includes(role as never))
				.map(([id]) => id);
		expect(holders("owner")).toEqual([OWNER_MODEL]);
		expect(holders("owner_cheap")).toEqual([OWNER_CHEAP_MODEL]);
		expect(holders("reply_judge")).toEqual([DEFAULT_REPLY_JUDGE_MODEL]);
		expect(holders("eval_caller")).toEqual([EVAL_DEFAULT_MODELS.caller]);
		expect(holders("eval_judge")).toEqual([EVAL_DEFAULT_MODELS.judge]);
		for (const id of [
			OWNER_MODEL,
			OWNER_CHEAP_MODEL,
			DEFAULT_REPLY_JUDGE_MODEL,
			...Object.values(EVAL_DEFAULT_MODELS),
		])
			expect(lifecycle.models[id as string]?.use).toBe("pinned");
	});
});
