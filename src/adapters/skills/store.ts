import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
	type FetchedSkill,
	type SkillCatalogue,
	SkillError,
	type SkillFile,
	type SkillGrant,
	type SkillListing,
	type SkillStore,
} from "./port.js";

/**
 * Quarantine on disk, one folder per content hash, and the two catalogues. The file walk (no
 * links, caps, SKILL.md and references/ only) is ported from trent-core `skills/git-install.ts`
 * (MIT, the owner's own repository). Its git clone is not used here: the owner's approval is for
 * GET requests to named hosts, so a remote skill is read file by file at a full commit, and each
 * file is checked against the blob id in that commit's tree.
 */

const MAX_FILES = 64;
const MAX_BYTES = 512 * 1024;
const FULL_SHA = /^[0-9a-f]{40}$/;
const TEXT = /^(SKILL\.md|references\/[A-Za-z0-9._/-]+\.(md|txt))$/;
const taken = (path: string): boolean =>
	TEXT.test(path) && !path.includes("..");

export function skillHash(files: readonly SkillFile[]): string {
	const hash = createHash("sha256");
	for (const file of [...files].sort((a, b) => (a.path < b.path ? -1 : 1))) {
		const bytes = Buffer.from(file.text, "utf8");
		hash.update(`${JSON.stringify(file.path)}:${bytes.length}\n`);
		hash.update(bytes);
	}
	return hash.digest("hex");
}

function walk(root: string): { files: SkillFile[]; dropped: string[] } {
	const files: SkillFile[] = [];
	const dropped: string[] = [];
	const visit = (rel: string): void => {
		for (const entry of readdirSync(join(root, rel)).sort()) {
			const path = rel === "" ? entry : `${rel}/${entry}`;
			const stat = lstatSync(join(root, path));
			if (stat.isSymbolicLink()) throw new SkillError("symlink");
			if (stat.isDirectory()) visit(path);
			else if (!stat.isFile() || !taken(path)) dropped.push(path);
			else if (stat.size > MAX_BYTES) throw new SkillError("too_large");
			else if (files.length >= MAX_FILES)
				throw new SkillError("too_many_files");
			else files.push({ path, text: readFileSync(join(root, path), "utf8") });
		}
	};
	visit("");
	if (!files.some((f) => f.path === "SKILL.md"))
		throw new SkillError("no_skill_md");
	return { files, dropped };
}

export class DiskSkillStore implements SkillStore {
	constructor(
		readonly catalogues: readonly SkillCatalogue[],
		private readonly folder: string,
	) {}

	async quarantine(files: readonly SkillFile[]): Promise<string> {
		if (!files.every((f) => taken(f.path)) || files.length === 0)
			throw new SkillError("bad_path");
		const sha = skillHash(files);
		const target = join(this.folder, sha);
		if ((await this.read(sha)) !== undefined) return sha;
		const staging = join(this.folder, `.staging-${sha}`);
		await rm(staging, { recursive: true, force: true });
		for (const file of files) {
			await mkdir(dirname(join(staging, file.path)), {
				recursive: true,
				mode: 0o700,
			});
			await writeFile(join(staging, file.path), file.text, { mode: 0o600 });
		}
		await rm(target, { recursive: true, force: true });
		await rename(staging, target);
		return sha;
	}

	async read(sha256: string): Promise<SkillFile[] | undefined> {
		if (!/^[0-9a-f]{64}$/.test(sha256)) return undefined;
		try {
			const { files, dropped } = walk(join(this.folder, sha256));
			return dropped.length === 0 && skillHash(files) === sha256
				? files
				: undefined;
		} catch {
			return undefined;
		}
	}
}

/** The owner's own folder of SKILL.md folders. */
export class LocalSkillCatalogue implements SkillCatalogue {
	readonly kind = "local" as const;
	readonly hosts: readonly string[] = [];
	constructor(private readonly folder: string) {}

	async search(query: string): Promise<SkillListing[]> {
		const needle = query.toLowerCase();
		return readdirSync(this.folder, { withFileTypes: true })
			.filter((e) => e.isDirectory() && /^[A-Za-z0-9._-]+$/.test(e.name))
			.flatMap((e) => {
				try {
					const text = readFileSync(
						join(this.folder, e.name, "SKILL.md"),
						"utf8",
					).slice(0, 4000);
					if (!`${e.name} ${text}`.toLowerCase().includes(needle)) return [];
					return [
						{
							ref: `local:${e.name}`,
							name: e.name,
							description: text.slice(0, 400),
							source: "the owner's skills folder",
						},
					];
				} catch {
					return [];
				}
			})
			.slice(0, 20);
	}

	async fetch(ref: string): Promise<FetchedSkill> {
		const name = /^local:([A-Za-z0-9._-]+)$/.exec(ref)?.[1];
		if (name === undefined || /^\.+$/.test(name))
			throw new SkillError("bad_ref");
		const root = join(realpathSync(this.folder), name);
		if (!lstatSync(root).isDirectory()) throw new SkillError("not_found");
		return { source: ref, revision: "local", ...walk(root) };
	}
}

export type FetchText = (
	url: string,
	signal: AbortSignal,
) => Promise<{ status: number; text: string }>;

/**
 * GitHub, read only. Off unless the owner sets the switch; every request spends the task's
 * grant. A reference is `owner/repo[/folder]@<full commit>`.
 */
export class GithubSkillCatalogue implements SkillCatalogue {
	readonly kind = "online" as const;
	readonly hosts = ["api.github.com", "raw.githubusercontent.com"];
	constructor(private readonly get: FetchText) {}

	async #get(
		url: string,
		signal: AbortSignal,
		grant: SkillGrant | undefined,
	): Promise<string> {
		const { protocol, hostname } = new URL(url);
		if (
			grant === undefined ||
			grant.requests_left <= 0 ||
			protocol !== "https:" ||
			!grant.hosts.includes(hostname)
		)
			throw new SkillError("not_granted");
		grant.requests_left -= 1;
		const { status, text } = await this.get(url, signal);
		if (status !== 200) throw new SkillError("http_error");
		if (text.length > 4 * MAX_BYTES) throw new SkillError("too_large");
		return text;
	}

	async search(
		query: string,
		signal: AbortSignal,
		grant?: SkillGrant,
	): Promise<SkillListing[]> {
		const body = JSON.parse(
			await this.#get(
				`https://api.github.com/search/repositories?per_page=5&q=${encodeURIComponent(`${query} SKILL.md in:readme,description`)}`,
				signal,
				grant,
			),
		) as { items?: { full_name?: string; description?: string | null }[] };
		const out: SkillListing[] = [];
		for (const item of (body.items ?? []).slice(0, 5)) {
			const repo = item.full_name ?? "";
			if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repo)) continue;
			const head = JSON.parse(
				await this.#get(
					`https://api.github.com/repos/${repo}/commits?per_page=1`,
					signal,
					grant,
				),
			) as { sha?: string }[];
			const sha = head[0]?.sha ?? "";
			if (!FULL_SHA.test(sha)) continue;
			out.push({
				ref: `${repo}@${sha}`,
				name: repo,
				description: (item.description ?? "").slice(0, 400),
				source: `https://github.com/${repo}`,
			});
		}
		return out;
	}

	async fetch(
		ref: string,
		signal: AbortSignal,
		grant?: SkillGrant,
	): Promise<FetchedSkill> {
		const match =
			/^([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)((?:\/[A-Za-z0-9._-]+)*)@([0-9a-f]{40})$/.exec(
				ref,
			);
		if (match === null) throw new SkillError("pin_a_commit");
		const [, repo, folder = "", sha = ""] = match;
		if (/(^|\/)\.+($|\/)/.test(`${repo}${folder}`))
			throw new SkillError("bad_ref");
		const tree = JSON.parse(
			await this.#get(
				`https://api.github.com/repos/${repo}/git/trees/${sha}?recursive=1`,
				signal,
				grant,
			),
		) as {
			truncated?: boolean;
			tree?: { path: string; type: string; sha: string; mode: string }[];
		};
		if (tree.truncated === true) throw new SkillError("too_many_files");
		const prefix = folder === "" ? "" : `${folder.slice(1)}/`;
		const files: SkillFile[] = [];
		const dropped: string[] = [];
		for (const entry of tree.tree ?? []) {
			if (entry.type !== "blob" || !entry.path.startsWith(prefix)) continue;
			const path = entry.path.slice(prefix.length);
			if (!taken(path)) {
				dropped.push(path);
				continue;
			}
			if (entry.mode === "120000") throw new SkillError("symlink");
			if (files.length >= MAX_FILES) throw new SkillError("too_many_files");
			const text = await this.#get(
				`https://raw.githubusercontent.com/${repo}/${sha}/${prefix}${path}`,
				signal,
				grant,
			);
			const bytes = Buffer.from(text, "utf8");
			const blob = createHash("sha1")
				.update(`blob ${bytes.length}\0`)
				.update(bytes)
				.digest("hex");
			if (blob !== entry.sha) throw new SkillError("content_mismatch");
			files.push({ path, text });
		}
		if (!files.some((f) => f.path === "SKILL.md"))
			throw new SkillError("no_skill_md");
		return {
			source: `https://github.com/${repo}${folder}`,
			revision: sha,
			files,
			dropped: dropped.slice(0, 200),
		};
	}
}
