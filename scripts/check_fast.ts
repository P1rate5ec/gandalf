/**
 * Tiered gate: `pnpm check:fast`. It plans from the files changed on this branch.
 * A change that vitest's import graph cannot see (configuration, data, a deleted
 * source file) selects the full gate; anything else runs lint on the changed
 * files, tsc, the boundary check, the security tests, and the affected tests.
 * It fails closed: an unreadable base, or a path it cannot trust, selects full.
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

/** Roots whose non-TypeScript, non-markdown files are outside vitest's import graph. */
const DATA_ROOTS = ["src/", "tests/", "config/", "evals/", "references/"];
const LINT_EXTENSIONS = [".ts", ".js", ".mjs", ".cjs", ".json", ".jsonc"];
const RELATED_ROOTS = ["src/", "tests/", "scripts/"];
const DEFAULT_BASE = "origin/k1/kernel";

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

function hasExtension(path: string, extensions: readonly string[]): boolean {
	return extensions.some((ext) => path.endsWith(ext));
}

function underAny(path: string, roots: readonly string[]): boolean {
	return roots.some((root) => path.startsWith(root));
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
	return FULL_TRIGGERS.some((t) =>
		t.endsWith("/") ? path.startsWith(t) : path === t,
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

export function planFastGate(
	changed: readonly string[],
	exists: (path: string) => boolean = existsSync,
): Plan {
	for (const path of changed) assertTrusted(path);
	const reasons: string[] = [];
	for (const path of changed) {
		if (triggerFor(path)) {
			reasons.push(`${path} is a full-suite trigger`);
		} else if (
			underAny(path, DATA_ROOTS) &&
			!path.endsWith(".ts") &&
			!path.endsWith(".md")
		) {
			reasons.push(`${path} is data outside the import graph`);
		} else if (
			path.startsWith("src/") &&
			path.endsWith(".ts") &&
			!exists(path)
		) {
			reasons.push(`${path} was deleted from src/`);
		}
	}
	if (reasons.length > 0) return fullPlan(reasons.join("; "));

	const live = [...new Set(changed)].filter((p) => exists(p)).sort();
	const lint = live.filter((p) => hasExtension(p, LINT_EXTENSIONS));
	const related = live.filter(
		(p) => p.endsWith(".ts") && underAny(p, RELATED_ROOTS),
	);
	const steps: Step[] = [];
	if (lint.length > 0)
		steps.push({
			name: "biome",
			cmd: "biome",
			args: ["check", "--no-errors-on-unmatched", ...lint],
		});
	steps.push(TSC, BOUNDARIES, SECURITY);
	if (related.length > 0)
		steps.push({
			name: "affected",
			cmd: "vitest",
			args: ["related", "--run", "--passWithNoTests", ...related],
		});
	return {
		mode: "fast",
		reason: `${live.length} changed file(s) present, none force the full suite`,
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

function lines(output: string): string[] {
	return output.split("\n").filter((line) => line !== "");
}

function changedFiles(base: string): string[] {
	const mergeBase = git(["merge-base", base, "HEAD"]).trim();
	return [
		...new Set([
			...lines(git(["diff", "--name-only", `${mergeBase}...HEAD`])),
			...lines(git(["diff", "--name-only"])),
			...lines(git(["diff", "--name-only", "--cached"])),
			...lines(git(["ls-files", "--others", "--exclude-standard"])),
		]),
	];
}

function seconds(ms: number): string {
	return (ms / 1000).toFixed(1);
}

function main(): void {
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
		plan = planFastGate(changedFiles(args.base));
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
	main();
}
