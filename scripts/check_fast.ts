/**
 * Tiered gate: `pnpm check:fast`. It plans from the files changed on this branch.
 * Fast only when every change is a present .ts file under src/, tests/ or scripts/
 * (each src/ and scripts/ one with a test that selects it) or markdown no test reads:
 * lint on those files, tsc, the boundary check, the security tests, the affected tests.
 * Anything else selects the full gate. It fails closed: an unreadable base, a path it
 * cannot trust, or no answer about a file's tests selects full.
 * Usage: tsx scripts/check_fast.ts [--base <ref>] [--dry-run]
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type Step = {
	name: string;
	cmd: string;
	args: readonly string[];
};

export type Plan = {
	mode: "fast" | "full";
	reason: string;
	steps: readonly Step[];
};

export type Args = { base: string; dryRun: boolean };

/** An exact path, or a directory prefix (ends in "/"): a change here forces full. */
export const FULL_TRIGGERS: readonly string[] = [
	"package.json",
	"pnpm-lock.yaml",
	"vitest.config.ts",
	"tsconfig.json",
	"biome.json",
	".nvmrc",
	".github/workflows/",
	"tests/support/",
	"scripts/check_fast.ts",
];

/** Where `vitest related` looks for a changed TypeScript file. */
const CODE_ROOTS = ["src/", "tests/", "scripts/"];
/** Roots whose files tests run or read as text; `related` must also select a test here. */
const SOURCE_ROOTS = ["src/", "scripts/"];
/** Markdown under these is (or may be) read by a test. */
const READ_MARKDOWN_ROOTS = [
	...CODE_ROOTS,
	"config/",
	"evals/",
	"testdrive/",
	"native/",
	"docs/decisions/",
	"docs/superpowers/",
];
const DEFAULT_BASE = "origin/k1/kernel";
/** More changed paths than this go to the full gate instead of onto an argv. */
const MAX_PATHS = 2000;

const TSC: Step = { name: "tsc", cmd: "tsc", args: ["--noEmit"] };
const BOUNDARIES: Step = {
	name: "boundaries",
	cmd: "tsx",
	args: ["scripts/check_import_boundaries.ts"],
};
const SECURITY: Step = {
	name: "security",
	cmd: "vitest",
	args: ["run", "tests/security"],
};

/** Case is ignored: on a case-insensitive disk, another spelling is the same file. */
function underAny(path: string, roots: readonly string[]): boolean {
	const lower = path.toLowerCase();
	return roots.some((root) => lower.startsWith(root.toLowerCase()));
}

/** Drops leading "./" and trailing "/", which would otherwise slip past every rule. */
function normalise(path: string): string {
	return path.replace(/^(\.\/)+/, "").replace(/\/+$/, "");
}

function assertTrusted(path: string): void {
	if (
		path === "" ||
		path.startsWith("/") ||
		path.includes("\\") ||
		path.includes("\0") ||
		path.split("/").some((part) => part === "..")
	)
		throw new Error(`untrusted changed path: ${JSON.stringify(path)}`);
}

function triggerFor(path: string): boolean {
	const lower = path.toLowerCase();
	return FULL_TRIGGERS.some((t) =>
		// A directory trigger also matches the directory's own name.
		t.endsWith("/")
			? `${lower}/`.startsWith(t.toLowerCase())
			: lower === t.toLowerCase(),
	);
}

export function fullPlan(reason: string): Plan {
	return {
		mode: "full",
		reason,
		steps: [
			{ name: "biome", cmd: "biome", args: ["check", "."] },
			TSC,
			BOUNDARIES,
			{ name: "vitest", cmd: "vitest", args: ["run"] },
		],
	};
}

/** The tests `vitest related` would select for a file. Unknown means none: the full gate. */
export type TestsFor = (path: string) => readonly string[];

export function planFastGate(
	changed: readonly string[],
	exists: (path: string) => boolean = existsSync,
	testsFor: TestsFor = () => [],
): Plan {
	// Rules and tool args use the normalised path; reasons name it as it was given.
	const given = new Map(changed.map((path) => [normalise(path), path]));
	const paths = [...given.keys()];
	for (const path of paths) assertTrusted(path);
	if (paths.length > MAX_PATHS)
		return fullPlan(`${paths.length} changed paths, more than ${MAX_PATHS}`);
	const reasons: string[] = [];
	const code: string[] = [];
	for (const [path, name] of given) {
		if (triggerFor(path)) {
			reasons.push(`${name} is a full-suite trigger`);
		} else if (path.toLowerCase().endsWith(".md")) {
			if (underAny(path, READ_MARKDOWN_ROOTS))
				reasons.push(`${name} is markdown a test may read`);
		} else if (!path.endsWith(".ts") || !underAny(path, CODE_ROOTS)) {
			reasons.push(`${name} is outside what the import graph covers`);
		} else if (!exists(path)) {
			reasons.push(`${name} was deleted`);
		} else code.push(path);
	}
	if (reasons.length > 0) return fullPlan(reasons.join("; "));

	// A test can run a source as a child process or read it as text, which `related`
	// cannot see: it would then select nothing and pass.
	for (const path of code.filter((p) => underAny(p, SOURCE_ROOTS))) {
		const name = given.get(path) ?? path;
		try {
			if (testsFor(path).length === 0)
				reasons.push(`${name} has no test that related would select`);
		} catch {
			reasons.push(`the tests for ${name} could not be listed`);
		}
	}
	if (reasons.length > 0) return fullPlan(reasons.join("; "));

	code.sort();
	const steps: Step[] = [];
	if (code.length > 0)
		steps.push({
			name: "biome",
			cmd: "biome",
			args: ["check", "--no-errors-on-unmatched", ...code],
		});
	steps.push(TSC, BOUNDARIES, SECURITY);
	if (code.length > 0)
		steps.push({
			name: "affected",
			cmd: "vitest",
			args: ["related", "--run", "--passWithNoTests", ...code],
		});
	return {
		mode: "fast",
		reason: `${code.length} changed TypeScript file(s), none force the full suite`,
		steps,
	};
}

export function parseArgs(argv: readonly string[]): Args {
	let base = DEFAULT_BASE;
	let dryRun = false;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--dry-run") dryRun = true;
		else if (arg === "--base") {
			const value = argv[i + 1];
			if (value === undefined || value === "" || value.startsWith("--"))
				throw new Error("--base needs a value");
			base = value;
			i++;
		} else throw new Error(`unknown argument: ${String(arg)}`);
	}
	return { base, dryRun };
}

function git(args: readonly string[]): string {
	return execFileSync("git", [...args], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		maxBuffer: 64 * 1024 * 1024,
	});
}

/**
 * Every path that differs from the merge base: committed, unstaged, staged and untracked.
 * NUL-separated, so a name with spaces or quotes arrives as it is; without rename detection,
 * so a file moved out of src/ still shows as deleted.
 */
export function collectChanged(
	run: (args: readonly string[]) => string,
	base: string,
): string[] {
	const mergeBase = run(["merge-base", base, "HEAD"]).trim();
	const diff = ["diff", "--name-only", "--no-renames", "-z"];
	const listings = [
		[...diff, `${mergeBase}...HEAD`],
		diff,
		[...diff, "--cached"],
		["ls-files", "--others", "--exclude-standard", "-z"],
	];
	const found = listings.flatMap((args) => run(args).split("\0"));
	return [...new Set(found.filter((path) => path !== ""))].sort();
}

function seconds(ms: number): string {
	return (ms / 1000).toFixed(1);
}

/**
 * Asks vitest which test files `related` would select for each file, without running any:
 * one instance, its `related` setting changed per file. A file whose answer cannot be got
 * is left out, and asking for it then throws.
 */
async function relatedTests(paths: readonly string[]): Promise<TestsFor> {
	const found = new Map<string, readonly string[]>();
	try {
		const { createVitest } = await import("vitest/node");
		const vitest = await createVitest("test", { watch: false });
		try {
			for (const path of paths) {
				vitest.config.related = [resolve(path)];
				const specs = await vitest.getRelevantTestSpecifications();
				found.set(
					path,
					specs.map((spec) => spec.moduleId),
				);
			}
		} finally {
			await vitest.close();
		}
	} catch (error) {
		const why = (error as Error).message.split("\n")[0];
		process.stderr.write(`check:fast: cannot list related tests (${why})\n`);
	}
	return (path) => {
		const tests = found.get(path);
		if (tests === undefined) throw new Error(`no answer for ${path}`);
		return tests;
	};
}

/** Plans from git; vitest is asked only when nothing else already forces the full gate. */
async function planFromGit(base: string): Promise<Plan> {
	const changed = collectChanged(git, base);
	const asked: string[] = [];
	const first = planFastGate(changed, existsSync, (path) => {
		asked.push(path);
		return [path];
	});
	if (first.mode === "full" || asked.length === 0) return first;
	return planFastGate(changed, existsSync, await relatedTests(asked));
}

async function main(): Promise<void> {
	const root = resolve(join(dirname(fileURLToPath(import.meta.url)), ".."));
	process.chdir(root);
	let args: Args;
	try {
		args = parseArgs(process.argv.slice(2));
	} catch (error) {
		process.stderr.write(`check:fast: ${(error as Error).message}\n`);
		process.exit(2);
	}
	let plan: Plan;
	try {
		plan = await planFromGit(args.base);
	} catch (error) {
		const why = (error as Error).message.split("\n")[0];
		process.stderr.write(`check:fast: cannot plan (${why}); using full\n`);
		plan = fullPlan(`cannot plan from git: ${why}`);
	}
	process.stdout.write(`mode: ${plan.mode}\nreason: ${plan.reason}\n`);
	for (const step of plan.steps)
		process.stdout.write(
			`step ${step.name}: ${step.cmd} ${step.args.join(" ")}\n`,
		);
	if (args.dryRun) return;

	const start = Date.now();
	for (const step of plan.steps) {
		const stepStart = Date.now();
		const result = spawnSync(`node_modules/.bin/${step.cmd}`, [...step.args], {
			stdio: "inherit",
		});
		process.stdout.write(
			`step ${step.name}: ${seconds(Date.now() - stepStart)}s\n`,
		);
		if (result.status !== 0) {
			process.exit(result.status ?? 1);
		}
	}
	process.stdout.write(`total: ${seconds(Date.now() - start)}s\n`);
}

if (
	process.argv[1] !== undefined &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	await main();
}
