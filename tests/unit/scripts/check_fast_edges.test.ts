// Edge cases for scripts/check_fast.ts. collectChanged is not exported yet, so
// this file fails at import until the coder adds it. The planFastGate cases
// below are defects in the current planner. No test runs real git.

import { describe, expect, test } from "vitest";
import { collectChanged, planFastGate } from "../../../scripts/check_fast.js";

const FULL_ARGS = [
	["check", "."],
	["--noEmit"],
	["scripts/check_import_boundaries.ts"],
	["run"],
] as const;

/**
 * Fail closed is either a throw (the command then runs the full suite) or a
 * full plan whose argv is the short full suite, not the changed paths.
 */
function expectFailClosed(
	changed: readonly string[],
	exists: (path: string) => boolean,
	reasonNeedle: string,
): void {
	let rejected = false;
	let plan: ReturnType<typeof planFastGate> | undefined;
	try {
		plan = planFastGate(changed, exists);
	} catch {
		rejected = true;
	}
	if (rejected || plan === undefined) return;
	expect(plan.mode, plan.reason).toBe("full");
	expect(plan.reason.toLowerCase()).toContain(reasonNeedle.toLowerCase());
	expect(plan.steps.map((step) => [...step.args])).toEqual(
		FULL_ARGS.map((args) => [...args]),
	);
}

describe("collectChanged", () => {
	test("asks git for NUL-separated names, keeps odd paths, and sorts them", () => {
		// Without --no-renames, a file moved out of src/ is only the new name,
		// so the deletion that must force the full suite disappears.
		const base = "main";
		const mergeBase = "abc123def456";
		const calls: string[][] = [];
		const git = (args: readonly string[]): string => {
			const copy = [...args];
			calls.push(copy);
			if (copy[0] === "merge-base") return `${mergeBase}\n`;
			if (copy.includes("--cached")) return `src/my file.ts\0src/say "hi".ts\0`;
			if (copy[0] === "ls-files") return "src/héllo.ts\0\0";
			if (copy.at(-1) === `${mergeBase}...HEAD`)
				return "src/b.ts\0src/a.ts\0src/old-name.ts\0\0";
			return "src/a.ts\0src/new-name.ts\0";
		};

		expect(collectChanged(git, base)).toEqual([
			"src/a.ts",
			"src/b.ts",
			"src/héllo.ts",
			"src/my file.ts",
			"src/new-name.ts",
			"src/old-name.ts",
			'src/say "hi".ts',
		]);
		expect(calls).toEqual([
			["merge-base", base, "HEAD"],
			["diff", "--name-only", "--no-renames", "-z", `${mergeBase}...HEAD`],
			["diff", "--name-only", "--no-renames", "-z"],
			["diff", "--name-only", "--no-renames", "-z", "--cached"],
			["ls-files", "--others", "--exclude-standard", "-z"],
		]);
	});

	test("a merge-base failure is thrown to the caller", () => {
		const git = (): string => {
			throw new Error("no merge base");
		};
		expect(() => collectChanged(git, "origin/k1/kernel")).toThrow(
			"no merge base",
		);
	});
});

describe("paths that hide a full-suite rule", () => {
	// Today package.json/, .nvmrc/ and scripts/check_fast.ts/ are fast: the
	// exact trigger compare does not see the path once a slash is appended,
	// and the slash also stops the lint extension check, so the plan is only
	// tsc, boundaries and security.
	test.each(["package.json/", ".nvmrc/", "scripts/check_fast.ts/"])(
		"%s still forces the full suite",
		(path) => {
			expectFailClosed([path], () => true, path.slice(0, -1));
		},
	);

	// Today a leading "./" fails every startsWith root check. "./package.json"
	// and "./config/..." stay fast, and a deleted "./src/gone.ts" does not
	// count as a deleted file under src/.
	test.each([
		["./package.json", "package.json"],
		["./config/business/business.yaml", "business.yaml"],
		["./src/gone.ts", "src/gone.ts"],
	] as const)("%s is not trusted as a fast change", (path, needle) => {
		const exists = (candidate: string) =>
			path !== "./src/gone.ts" ||
			(candidate !== "./src/gone.ts" && candidate !== "src/gone.ts");
		expectFailClosed([path], exists, needle);
	});

	// Today "./src/a.ts" is linted and then omitted from vitest related,
	// because related roots are matched with startsWith("src/").
	test("a src file written with ./ is still an affected test", () => {
		let rejected = false;
		let plan: ReturnType<typeof planFastGate> | undefined;
		try {
			plan = planFastGate(["./src/a.ts"], () => true);
		} catch {
			rejected = true;
		}
		if (rejected || plan === undefined) return;
		if (plan.mode === "full") return;
		const args =
			plan.steps.find((step) => step.name === "affected")?.args ?? [];
		expect(args.includes("src/a.ts") || args.includes("./src/a.ts")).toBe(true);
	});

	// Today trigger equality is case-sensitive, so on a case-insensitive
	// disk Package.json, .NVMRC and Tests/support/ are a different path and
	// stay on the fast plan.
	test.each([
		["Package.json", "package.json"],
		[".NVMRC", ".nvmrc"],
		["Tests/support/db.ts", "tests/support"],
	] as const)("%s matches its trigger regardless of case", (path, needle) => {
		expectFailClosed([path], () => true, needle);
	});

	// Today 2001 source files are copied into the biome and vitest argv
	// (biome has 2003 args, affected has 2004). Over about 2000 paths the
	// plan has to be the short full suite.
	test("more than about 2000 paths is the full suite", () => {
		const changed = Array.from(
			{ length: 2001 },
			(_, index) => `src/f${String(index).padStart(4, "0")}.ts`,
		);
		let rejected = false;
		let plan: ReturnType<typeof planFastGate> | undefined;
		try {
			plan = planFastGate(changed, () => true);
		} catch {
			rejected = true;
		}
		if (rejected || plan === undefined) return;
		expect(plan.mode, plan.reason).toBe("full");
		expect(plan.steps.map((step) => step.args.length)).toEqual([2, 1, 1, 1]);
	});
});
