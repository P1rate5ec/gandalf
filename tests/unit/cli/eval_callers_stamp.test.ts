import { describe, expect, test } from "vitest";
import { stampRelease } from "../../../src/cli/eval_callers.js";
import { loadDemoBusiness } from "../../../src/evals/demo_business.js";
import type { ReleaseUnitModels } from "../../../src/evals/release_unit.js";

/**
 * Stamping a run with its release unit (src/cli/eval_callers.ts). The seam pinned here:
 *
 *   export function stampRelease(
 *     git: (args: readonly string[]) => string,   // runs `git <args>`, returns stdout, throws on failure
 *     ctx: { stdout(text: string): void },
 *     models: ReleaseUnitModels,
 *     demo: DemoBusiness,
 *   ): ReleaseUnit | undefined
 *
 * The command passes a runner around execFileSync("git", ...); these tests pass a fake one, so no
 * git process runs. The dirty flag must not depend on the user's git settings (a
 * status.showUntrackedFiles=no in their config hides new files), and nothing the runner returns or
 * throws, nor a commit id releaseUnit refuses, may throw out of the stamp: the run goes on with
 * no release unit and says why on one line, `release unit: none (<reason>)`.
 */

const MODELS: ReleaseUnitModels = {
	receptionist: "scripted",
	caller: "scripted",
	judge: "scripted",
};
const COMMIT_40 = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_64 = "ab".repeat(32);

const demo = loadDemoBusiness();

/** A fake git: `rev-parse` gives `head`, `status` gives `status`; every call is recorded. */
function fakeGit(head: string, status: string) {
	const calls: string[][] = [];
	const git = (args: readonly string[]): string => {
		calls.push([...args]);
		if (args.includes("rev-parse")) return `${head}\n`;
		if (args.includes("status")) return status;
		throw new Error(`fake git: unexpected call ${args.join(" ")}`);
	};
	return { git, calls };
}

function capture() {
	const out: string[] = [];
	return { out, ctx: { stdout: (text: string) => out.push(text) } };
}

const NONE_LINE = /^release unit: none \(\S.*\)\n?$/;

test("the seam exists: stampRelease is exported and takes a git runner", () => {
	expect(typeof stampRelease).toBe("function");
});

describe("the dirty flag does not depend on the user's git settings", () => {
	test("the status call asks for porcelain output and every untracked file", () => {
		const { git, calls } = fakeGit(COMMIT_40, "");
		const { ctx } = capture();
		stampRelease(git, ctx, MODELS, demo);
		const status = calls.filter((c) => c.includes("status"));
		expect(status).toHaveLength(1);
		expect(status[0]).toContain("--porcelain");
		expect(status[0]).toContain("--untracked-files=all");
	});
});

describe("a clean, a dirty and an untracked tree", () => {
	test("a 40-hex commit and an empty status give the unit with dirty false", () => {
		const { git } = fakeGit(COMMIT_40, "");
		const { ctx, out } = capture();
		const unit = stampRelease(git, ctx, MODELS, demo);
		expect(unit?.commit).toBe(COMMIT_40);
		expect(unit?.dirty).toBe(false);
		expect(unit?.models).toEqual(MODELS);
		expect(out.join("")).not.toMatch(/release unit: none/);
	});

	test("a modified file in the status gives dirty true", () => {
		const { git } = fakeGit(COMMIT_40, " M src/cli/eval_callers.ts\n");
		const { ctx } = capture();
		const unit = stampRelease(git, ctx, MODELS, demo);
		expect(unit?.commit).toBe(COMMIT_40);
		expect(unit?.dirty).toBe(true);
	});

	test("an untracked file alone in the status gives dirty true", () => {
		const { git } = fakeGit(COMMIT_40, "?? src/new_file.ts\n");
		const { ctx } = capture();
		expect(stampRelease(git, ctx, MODELS, demo)?.dirty).toBe(true);
	});
});

describe("no release unit, said on one line, never a throw", () => {
	test("a commit id releaseUnit refuses (64 hex characters, a SHA-256 repository)", () => {
		const { git } = fakeGit(COMMIT_64, "");
		const { ctx, out } = capture();
		let unit: ReturnType<typeof stampRelease> | "not returned" = "not returned";
		expect(() => {
			unit = stampRelease(git, ctx, MODELS, demo);
		}).not.toThrow();
		expect(unit).toBeUndefined();
		const lines = out.filter((l) => l.startsWith("release unit:"));
		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatch(NONE_LINE);
	});

	test("git unavailable (the runner throws)", () => {
		const git = (): string => {
			throw new Error("spawn git ENOENT");
		};
		const { ctx, out } = capture();
		let unit: ReturnType<typeof stampRelease> | "not returned" = "not returned";
		expect(() => {
			unit = stampRelease(git, ctx, MODELS, demo);
		}).not.toThrow();
		expect(unit).toBeUndefined();
		const lines = out.filter((l) => l.startsWith("release unit:"));
		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatch(NONE_LINE);
	});
});
