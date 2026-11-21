// `pnpm preflight`, check 7 through the command: the last recorded gate against what git says
// (a stand-in git here; real git is in preflight_git.test.ts). Review DR2-7.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";
import { createTestDatabase, type TestDatabase } from "../../support/db.js";
import {
	FULL_BUSINESS,
	fakeGit,
	GATED_COMMIT,
	harness,
	loadPreflight,
	makeRepo,
	writeBusiness,
} from "./preflight_support.js";

let t: TestDatabase;
let repo: string;
let spoolDir: string;

beforeAll(loadPreflight);
beforeEach(async () => {
	t = await createTestDatabase();
	repo = makeRepo();
	writeBusiness(repo, FULL_BUSINESS);
	spoolDir = join(
		mkdtempSync(join(tmpdir(), "nick-preflight-spool-")),
		"spool",
	);
	mkdirSync(spoolDir, { mode: 0o700 });
});
afterEach(async () => {
	await t.close();
	rmSync(repo, { recursive: true, force: true });
	rmSync(join(spoolDir, ".."), { recursive: true, force: true });
});

const make = (
	over: Parameters<typeof harness>[0] extends infer O ? Partial<O> : never = {},
) => harness({ db: t.db, spoolDir, repoRoot: repo, ...over });

describe("the last recorded gate", () => {
	const gate = async (over: Parameters<typeof make>[0] = {}) => {
		const { run, report } = await make({ driver: "pglite", ...over }).json();
		const line = report.checks.find((check) => check.id === "gate.last_run");
		return { run, line };
	};

	test("HEAD is the gated commit: pass, with commit, verdict and date", async () => {
		const { line } = await gate();
		expect(line?.status).toBe("pass");
		expect(line?.details).toEqual({
			commit: GATED_COMMIT.slice(0, 12),
			verdict: "passed",
			complete: true,
			date: "2026-11-19T13:12:52.597Z",
			head_is_gated_commit: true,
		});
	});

	test("HEAD moved by a commit of records only (the gate record's own commit): pass", async () => {
		const calls: string[][] = [];
		const { run, line } = await gate({
			over: {
				git: fakeGit(repo, {
					head: "d".repeat(40),
					changed: ["docs/status/gate_runs.jsonl", "knowledge/log.md"],
					calls,
				}),
			},
		});
		expect(line?.status).toBe("pass");
		expect(line?.code).toBe("gate_passed_only_records_since");
		expect(run.code).toBe(0);
		// Argument arrays, plumbing only, the gated commit against HEAD.
		expect(calls).toEqual([
			["rev-parse", "--show-toplevel"],
			["rev-parse", "--verify", "HEAD"],
			["diff-index", "--name-only", "-z", "HEAD", "--"],
			["merge-base", "--is-ancestor", GATED_COMMIT, "HEAD"],
			[
				"diff-tree",
				"-r",
				"--name-only",
				"--no-commit-id",
				"-z",
				GATED_COMMIT,
				"HEAD",
			],
		]);
	});

	test("HEAD moved and code changed: a warning with the count, never a path", async () => {
		const { run, line } = await gate({
			over: {
				git: fakeGit(repo, {
					head: "d".repeat(40),
					changed: ["docs/sessions/a.md", "src/zz-private-name.ts"],
				}),
			},
		});
		expect(line?.status).toBe("warn");
		expect(line?.code).toBe("head_differs_from_gated_commit");
		expect(line?.details?.non_document_paths_changed).toBe(1);
		expect(run.all).not.toContain("zz-private-name");
		expect(run.code).toBe(0);
	});

	test("uncommitted changes to a tracked code file: a warning", async () => {
		const { line } = await gate({
			over: { git: fakeGit(repo, { uncommitted: ["src/x.ts"] }) },
		});
		expect(line?.code).toBe("working_tree_has_changes");
	});

	test("git's top level is another directory (a parent repository): unknown", async () => {
		const { run, line } = await gate({
			over: { git: fakeGit(repo, { top: join(repo, "..") }) },
		});
		expect(line?.status).toBe("unknown");
		expect(line?.code).toBe("not_this_repository");
		expect(run.code).toBe(1);
	});

	test("git is unavailable: unknown", async () => {
		const { line } = await gate({ over: { git: async () => undefined } });
		expect(line?.status).toBe("unknown");
		expect(line?.code).toBe("git_not_readable");
	});

	test("git throws: unknown, never a crash", async () => {
		const { line } = await gate({
			over: {
				git: async () => {
					throw new Error("spawn git ENOENT");
				},
			},
		});
		expect(line?.status).toBe("unknown");
	});

	test("the last run failed: fail", async () => {
		rmSync(repo, { recursive: true, force: true });
		repo = makeRepo({
			date: "2026-11-19T13:12:52.597Z",
			commit: GATED_COMMIT,
			complete: true,
			verdict: "failed",
		});
		writeBusiness(repo, FULL_BUSINESS);
		const { run, line } = await gate();
		expect(line?.status).toBe("fail");
		expect(run.code).toBe(1);
	});

	test("no record file: unknown", async () => {
		rmSync(join(repo, "docs/status/gate_runs.jsonl"));
		const { line } = await gate();
		expect(line?.status).toBe("unknown");
		expect(line?.code).toBe("gate_record_not_readable");
	});
});
