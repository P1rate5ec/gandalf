import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import {
	type GateGitFacts,
	isDocumentPath,
} from "../services/preflight/checks_gate.js";

/*
 * `pnpm preflight`: what git says about the working tree (review DR2-7). Every call is an
 * argument array without a shell, under the check's abort signal, with GIT_OPTIONAL_LOCKS=0
 * and an environment of PATH alone (so GIT_DIR, GIT_WORK_TREE and the like cannot point it
 * elsewhere). Each command reads objects and files only: none refreshes or writes the index.
 * `git diff` and `git status` are NOT used: both rewrite the index when a file's time changed,
 * and git 2.55 does so even with GIT_OPTIONAL_LOCKS=0 (observed 2026-11-21; the test pins it).
 */

export interface GitAnswer {
	/** True when git exited 0. */
	readonly ok: boolean;
	readonly stdout: string;
}

/** Runs git with `args` in `repoRoot`; undefined when git could not be started or was aborted. */
export type GitRunner = (
	repoRoot: string,
	args: readonly string[],
	signal: AbortSignal,
) => Promise<GitAnswer | undefined>;

export function gitRunner(
	source: Readonly<Record<string, string | undefined>> = process.env,
): GitRunner {
	return (repoRoot, args, signal) =>
		new Promise((resolve) => {
			try {
				execFile(
					"git",
					[...args],
					{
						cwd: repoRoot,
						signal,
						windowsHide: true,
						maxBuffer: 64 * 1024 * 1024,
						env: { PATH: source.PATH ?? "", GIT_OPTIONAL_LOCKS: "0" },
					},
					(error, stdout) => {
						if (error === null) return resolve({ ok: true, stdout });
						// A numeric code: git ran and said no. Anything else: it did not run.
						resolve(
							typeof (error as { code?: unknown }).code === "number"
								? { ok: false, stdout }
								: undefined,
						);
					},
				);
			} catch {
				resolve(undefined);
			}
		});
}

const paths = (answer: GitAnswer | undefined): string[] | undefined =>
	answer?.ok === true
		? answer.stdout.split("\0").filter((path) => path !== "")
		: undefined;

/** Above this many candidates the contents are not compared: all are reported as changed. */
const MAX_COMPARED = 200;

/**
 * `diff-index` judges by the index's recorded file times, so a file that was only touched is
 * listed too. For the paths that matter (not records) the working file's blob id is computed
 * (`hash-object` without -w stores nothing) and compared with HEAD's; a path whose content is
 * HEAD's is dropped. Whenever that cannot be done the path stays listed (the line then warns).
 * A change of the executable bit alone is not seen as a change here.
 */
async function withChangedContent(
	git: GitRunner,
	repoRoot: string,
	listed: readonly string[],
	signal: AbortSignal,
): Promise<{ paths: string[]; over_limit?: number }> {
	const candidates = listed.filter((path) => !isDocumentPath(path));
	const records = listed.filter((path) => isDocumentPath(path));
	// DR2-17: not a list of a thousand paths and not "changed": said as not compared.
	if (candidates.length > MAX_COMPARED)
		return { paths: records, over_limit: MAX_COMPARED };
	if (candidates.length === 0) return { paths: [...listed] };
	const tree = await git(
		repoRoot,
		["ls-tree", "-z", "HEAD", "--", ...candidates],
		signal,
	);
	const hashed = await git(
		repoRoot,
		["hash-object", "--", ...candidates],
		signal,
	);
	if (tree?.ok !== true || hashed?.ok !== true) return { paths: [...listed] };
	const inHead = new Map<string, string>();
	for (const entry of tree.stdout.split("\0")) {
		const tab = entry.indexOf("\t");
		const [, type, id] = entry.slice(0, Math.max(tab, 0)).split(" ");
		if (tab > 0 && type === "blob" && id !== undefined)
			inHead.set(entry.slice(tab + 1), id);
	}
	const ids = hashed.stdout.split("\n").filter((id) => id !== "");
	if (ids.length !== candidates.length) return { paths: [...listed] };
	return {
		paths: [
			...records,
			...candidates.filter((path, index) => inHead.get(path) !== ids[index]),
		],
	};
}

/**
 * The facts the gate line needs. `gated`: the recorded commit (40 hex digits, checked by the
 * caller). Stops early when this directory is not the top of its own working tree.
 */
export async function readGateGit(
	git: GitRunner,
	repoRoot: string,
	gated: string | undefined,
	signal: AbortSignal,
): Promise<GateGitFacts> {
	const top = await git(repoRoot, ["rev-parse", "--show-toplevel"], signal);
	if (top === undefined) return {};
	if (!top.ok) return { is_this_repository: false };
	const [here, there] = await Promise.all([
		realpath(repoRoot),
		realpath(top.stdout.trim()),
	]).catch(() => [undefined, undefined]);
	if (here === undefined || here !== there)
		return { is_this_repository: false };
	const head = await git(repoRoot, ["rev-parse", "--verify", "HEAD"], signal);
	const listed = paths(
		await git(
			repoRoot,
			["diff-index", "--name-only", "-z", "HEAD", "--"],
			signal,
		),
	);
	const uncommitted =
		listed === undefined
			? undefined
			: await withChangedContent(git, repoRoot, listed, signal);
	const facts: GateGitFacts = {
		is_this_repository: true,
		...(head?.ok === true ? { head: head.stdout.trim() } : {}),
		...(uncommitted === undefined
			? {}
			: { uncommitted_paths: uncommitted.paths }),
		...(uncommitted?.over_limit === undefined
			? {}
			: { uncommitted_over_limit: uncommitted.over_limit }),
	};
	if (gated === undefined || facts.head === undefined || facts.head === gated)
		return facts;
	const ancestor = await git(
		repoRoot,
		["merge-base", "--is-ancestor", gated, "HEAD"],
		signal,
	);
	const changed = paths(
		await git(
			repoRoot,
			["diff-tree", "-r", "--name-only", "--no-commit-id", "-z", gated, "HEAD"],
			signal,
		),
	);
	return {
		...facts,
		...(ancestor === undefined ? {} : { gated_is_ancestor: ancestor.ok }),
		...(changed === undefined ? {} : { changed_paths: changed }),
	};
}
