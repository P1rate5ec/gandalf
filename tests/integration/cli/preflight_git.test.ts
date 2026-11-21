// `pnpm preflight`, check 7 against real git (review DR2-7): small repositories made in a
// temporary directory (never this one), read through the command's own runner. The gate line
// passes when only records changed since the gated commit, warns on any other path or on an
// uncommitted change to a tracked file, and is unknown when the directory is not the top of
// its own working tree. The reads leave the index file byte for byte as it was.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { gitRunner, readGateGit } from "../../../src/cli/preflight_git.js";
import { decideGate } from "../../../src/services/preflight/checks_gate.js";

let root: string;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "nick-preflight-git-"));
});
afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

/** git for building the fixture: no user or system configuration, a fixed identity. */
function git(cwd: string, ...args: string[]): string {
	const done = spawnSync(
		"git",
		[
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@example.invalid",
			"-c",
			"commit.gpgsign=false",
			...args,
		],
		{
			cwd,
			encoding: "utf8",
			env: {
				PATH: process.env.PATH ?? "",
				GIT_CONFIG_GLOBAL: "/dev/null",
				GIT_CONFIG_NOSYSTEM: "1",
				HOME: root,
			},
		},
	);
	if (done.status !== 0) throw new Error(`fixture git ${args[0]} failed`);
	return done.stdout.trim();
}

function write(repo: string, path: string, text: string): void {
	mkdirSync(dirname(join(repo, path)), { recursive: true });
	writeFileSync(join(repo, path), text);
}

function commit(repo: string, files: Record<string, string>): string {
	for (const [path, text] of Object.entries(files)) write(repo, path, text);
	git(repo, "add", "-A");
	git(repo, "commit", "-q", "-m", "c");
	return git(repo, "rev-parse", "HEAD");
}

/** A repository whose first commit is the gated one. */
function fixture(): { repo: string; gated: string } {
	const repo = join(root, "repo");
	mkdirSync(repo);
	git(repo, "init", "-q");
	const gated = commit(repo, {
		"src/a.ts": "1\n",
		"docs/sessions/a.md": "1\n",
		"README.md": "1\n",
	});
	return { repo, gated };
}

const read = (repo: string, gated: string) =>
	readGateGit(gitRunner(), repo, gated, new AbortController().signal);
const record = (commit: string) => ({
	commit,
	verdict: "passed",
	complete: true,
	date: "2026-11-19T13:12:52.597Z",
});
const line = async (repo: string, gated: string) => {
	const got = decideGate(record(gated), await read(repo, gated));
	return `${got.status} ${got.code}`;
};

describe("the gate line against real git", () => {
	test("HEAD is the gated commit and the tree is clean: pass", async () => {
		const { repo, gated } = fixture();
		expect(await read(repo, gated)).toEqual({
			is_this_repository: true,
			head: gated,
			uncommitted_paths: [],
		});
		expect(await line(repo, gated)).toBe("pass gate_passed_on_head");
	});

	test("the commit that stores the gate record, and other records after it: pass", async () => {
		const { repo, gated } = fixture();
		commit(repo, { "docs/status/gate_runs.jsonl": "{}\n" });
		commit(repo, {
			"knowledge/log.md": "x\n",
			"stages/07_review/output/r.md": "x\n",
		});
		const facts = await read(repo, gated);
		expect(facts.gated_is_ancestor).toBe(true);
		expect([...(facts.changed_paths ?? [])].sort()).toEqual([
			"docs/status/gate_runs.jsonl",
			"knowledge/log.md",
			"stages/07_review/output/r.md",
		]);
		expect(await line(repo, gated)).toBe("pass gate_passed_only_records_since");
	});

	test.each([
		["a source file", "src/b.ts"],
		["the README", "README.md"],
		["a stage file outside output", "stages/07_review/CONTEXT.md"],
		["a path with a space and a non-ASCII letter", "src/a b é.ts"],
	])(
		"a later commit that changes %s: a warning with a count",
		async (_name, path) => {
			const { repo, gated } = fixture();
			commit(repo, { "docs/sessions/b.md": "2\n", [path]: "2\n" });
			const got = decideGate(record(gated), await read(repo, gated));
			expect(`${got.status} ${got.code}`).toBe(
				"warn head_differs_from_gated_commit",
			);
			expect(got.details?.non_document_paths_changed).toBe(1);
		},
	);

	test("an uncommitted change to a tracked source file, staged or not: a warning", async () => {
		const { repo, gated } = fixture();
		write(repo, "src/a.ts", "changed\n");
		expect(await line(repo, gated)).toBe("warn working_tree_has_changes");
		git(repo, "add", "src/a.ts");
		expect(await line(repo, gated)).toBe("warn working_tree_has_changes");
	});

	test("an uncommitted change to a record, and an untracked file, do not warn", async () => {
		const { repo, gated } = fixture();
		write(repo, "docs/sessions/a.md", "changed\n");
		write(repo, "scratch.txt", "untracked\n");
		expect(await line(repo, gated)).toBe("pass gate_passed_on_head");
	});

	test("a gated commit that is not in HEAD's history: a warning", async () => {
		const { repo, gated } = fixture();
		git(repo, "checkout", "-q", "--orphan", "other");
		commit(repo, { "src/z.ts": "z\n" });
		expect(await line(repo, gated)).toBe("warn gated_commit_not_an_ancestor");
	});

	test("a gated commit git does not have: unknown or a warning, never a pass", async () => {
		const { repo } = fixture();
		commit(repo, { "docs/sessions/b.md": "2\n" });
		expect(await line(repo, "e".repeat(40))).not.toMatch(/^pass/);
	});

	test("a directory inside another repository is not this repository: unknown", async () => {
		const { repo, gated } = fixture();
		const inner = join(repo, "var", "export");
		mkdirSync(inner, { recursive: true });
		expect(await read(inner, gated)).toEqual({ is_this_repository: false });
		expect(await line(inner, gated)).toBe("unknown not_this_repository");
	});

	test("a directory that is no repository at all: unknown", async () => {
		const plain = join(root, "plain");
		mkdirSync(plain);
		expect(await line(plain, "a".repeat(40))).toBe(
			"unknown not_this_repository",
		);
	});

	test("git that cannot be started: unknown", async () => {
		const { repo, gated } = fixture();
		const facts = await readGateGit(
			gitRunner({ PATH: join(root, "no-such-bin") }),
			repo,
			gated,
			new AbortController().signal,
		);
		expect(facts).toEqual({});
		expect(decideGate(record(gated), facts).code).toBe("git_not_readable");
	});

	test("the reads do not rewrite the index, even when a file's time changed", async () => {
		const { repo, gated } = fixture();
		commit(repo, { "src/b.ts": "2\n" });
		// Same content, another modification time: `git diff` and `git status` rewrite the index here.
		const later = new Date(Date.now() + 60_000);
		utimesSync(join(repo, "src/a.ts"), later, later);
		const index = join(repo, ".git", "index");
		const before = {
			digest: createHash("sha256").update(readFileSync(index)).digest("hex"),
			mtime: statSync(index).mtimeMs,
			inode: statSync(index).ino,
		};
		// DR2-21: no object is stored either (`hash-object -w` would add one per touched file).
		const objects = () =>
			(
				readdirSync(join(repo, ".git", "objects"), {
					recursive: true,
				}) as string[]
			)
				.map(String)
				.sort();
		const objectsBefore = objects();
		expect(objectsBefore.length).toBeGreaterThan(5);
		// The touched file's content is HEAD's: it is not reported as a change either.
		expect((await read(repo, gated)).uncommitted_paths).toEqual([]);
		write(repo, "src/b.ts", "edited\n");
		expect((await read(repo, gated)).uncommitted_paths).toEqual(["src/b.ts"]);
		expect(objects()).toEqual(objectsBefore);
		write(repo, "src/b.ts", "2\n");
		expect({
			digest: createHash("sha256").update(readFileSync(index)).digest("hex"),
			mtime: statSync(index).mtimeMs,
			inode: statSync(index).ino,
		}).toEqual(before);
	});

	test("more touched files than are compared (DR2-17): said as such, the index and the objects untouched", async () => {
		const { repo, gated } = fixture();
		const many = Object.fromEntries(
			Array.from({ length: 205 }, (_, i) => [`src/many/f${i}.ts`, `${i}\n`]),
		);
		const head = commit(repo, many);
		const later = new Date(Date.now() + 60_000);
		for (const path of Object.keys(many))
			utimesSync(join(repo, path), later, later);
		const facts = await read(repo, head);
		expect(facts.uncommitted_over_limit).toBe(200);
		expect(facts.uncommitted_paths).toEqual([]);
		const got = decideGate(record(head), facts);
		expect(`${got.status} ${got.code}`).toBe("warn working_tree_not_compared");
		expect(JSON.stringify(got)).not.toContain("205");
		expect(gated).not.toBe(head);
	});
});
