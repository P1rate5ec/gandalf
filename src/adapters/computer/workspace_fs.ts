import { randomBytes } from "node:crypto";
import { constants, lstatSync, realpathSync } from "node:fs";
import {
	type FileHandle,
	lstat,
	mkdir,
	open,
	readdir,
	rename,
	rm,
} from "node:fs/promises";
import { join } from "node:path";
import { checkRelativePath } from "../../domain/owner_agent/paths.js";
import { type Workspace, WorkspaceError } from "./port.js";

/**
 * The agent's files: one folder. Every part of a path is looked at without following links, the
 * file is opened without following one, and what was opened is compared with what was looked
 * at. A file with a second hard link is refused: its other name may be outside. Commands run in
 * the same folder between two calls here, so nothing is trusted from one call to the next.
 */

const MAX_FILE = 1_000_000;
const MAX_ENTRIES = 1000;
const MAX_SEARCH_FILES = 3000;
const MAX_MATCHES = 100;
const MAX_LINE = 400;
const SKIP = new Set(["node_modules", ".git"]);

const gone = (error: unknown): boolean =>
	(error as { code?: string }).code === "ENOENT";

export class FsWorkspace implements Workspace {
	readonly #root: string;

	constructor(root: string) {
		const stat = lstatSync(root);
		if (!stat.isDirectory() || realpathSync(root) !== root)
			throw new Error("the workspace must be a real folder, not a link");
		this.#root = root;
	}

	#check(raw: string, use: "read" | "write"): string[] {
		const checked = checkRelativePath(raw, use);
		if (!checked.ok) throw new WorkspaceError(checked.code);
		return checked.path === "." ? [] : checked.path.split("/");
	}

	/** Walks the folders of a path; each must be a real folder. `make` creates missing ones. */
	async #folder(parts: readonly string[], make: boolean): Promise<string> {
		let at = this.#root;
		for (const part of parts) {
			at = join(at, part);
			if (make)
				await mkdir(at).catch((error) => {
					if ((error as { code?: string }).code !== "EEXIST") throw error;
				});
			const stat = await lstat(at).catch((error) => {
				throw gone(error) ? new WorkspaceError("not_found") : error;
			});
			if (stat.isSymbolicLink()) throw new WorkspaceError("symlink");
			if (!stat.isDirectory()) throw new WorkspaceError("not_a_folder");
		}
		// The walk and the real place agree, so no part was swapped for a link meanwhile.
		if (realpathSync(at) !== at) throw new WorkspaceError("symlink");
		return at;
	}

	async #file(folder: string, name: string): Promise<string | undefined> {
		const path = join(folder, name);
		const stat = await lstat(path).catch((error) => {
			if (gone(error)) return undefined;
			throw error;
		});
		if (stat === undefined) return undefined;
		if (stat.isSymbolicLink()) throw new WorkspaceError("symlink");
		if (!stat.isFile()) throw new WorkspaceError("not_a_file");
		if (stat.nlink > 1) throw new WorkspaceError("hard_link");
		return path;
	}

	async #bytes(path: string): Promise<Buffer> {
		const before = await lstat(path);
		let file: FileHandle;
		try {
			file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
		} catch (error) {
			throw (error as { code?: string }).code === "ELOOP"
				? new WorkspaceError("symlink")
				: error;
		}
		try {
			const stat = await file.stat();
			if (stat.ino !== before.ino || stat.dev !== before.dev || stat.nlink > 1)
				throw new WorkspaceError("changed");
			if (!stat.isFile()) throw new WorkspaceError("not_a_file");
			if (stat.size > MAX_FILE) throw new WorkspaceError("too_large");
			if (realpathSync(path) !== path) throw new WorkspaceError("symlink");
			const buffer = Buffer.alloc(MAX_FILE + 1);
			const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
			if (bytesRead > MAX_FILE) throw new WorkspaceError("too_large");
			return buffer.subarray(0, bytesRead);
		} finally {
			await file.close();
		}
	}

	async read(raw: string): Promise<string> {
		const parts = this.#check(raw, "read");
		const name = parts.pop();
		if (name === undefined) throw new WorkspaceError("not_a_file");
		const path = await this.#file(await this.#folder(parts, false), name);
		if (path === undefined) throw new WorkspaceError("not_found");
		const bytes = await this.#bytes(path);
		if (bytes.includes(0)) throw new WorkspaceError("binary");
		return bytes.toString("utf8");
	}

	async write(raw: string, text: string): Promise<{ bytes: number }> {
		const parts = this.#check(raw, "write");
		const name = parts.pop();
		if (name === undefined) throw new WorkspaceError("not_a_file");
		const data = Buffer.from(text, "utf8");
		if (data.length > MAX_FILE) throw new WorkspaceError("too_large");
		const folder = await this.#folder(parts, true);
		await this.#file(folder, name);
		// A new file takes the old one's name: an existing file is never written through.
		const temp = join(folder, `.owner-${randomBytes(8).toString("hex")}.tmp`);
		const file = await open(
			temp,
			constants.O_WRONLY |
				constants.O_CREAT |
				constants.O_EXCL |
				constants.O_NOFOLLOW,
			0o644,
		);
		try {
			await file.writeFile(data);
		} finally {
			await file.close();
		}
		try {
			if (realpathSync(folder) !== folder) throw new WorkspaceError("symlink");
			await rename(temp, join(folder, name));
		} catch (error) {
			await rm(temp, { force: true });
			throw error;
		}
		return { bytes: data.length };
	}

	async edit(
		raw: string,
		from: string,
		to: string,
	): Promise<{ bytes: number }> {
		const text = await this.read(raw);
		const at = from === "" ? -1 : text.indexOf(from);
		if (at < 0) throw new WorkspaceError("no_match");
		if (text.indexOf(from, at + 1) >= 0) throw new WorkspaceError("not_unique");
		return this.write(
			raw,
			text.slice(0, at) + to + text.slice(at + from.length),
		);
	}

	async list(
		raw: string,
	): Promise<{ path: string; kind: "file" | "folder" }[]> {
		const parts = this.#check(raw, "read");
		return this.#entries(parts);
	}

	/** Links and secrets files are not listed. */
	async #entries(
		parts: readonly string[],
	): Promise<{ path: string; kind: "file" | "folder" }[]> {
		const folder = await this.#folder(parts, false);
		const entries = await readdir(folder, { withFileTypes: true });
		return entries
			.sort((a, b) => a.name.localeCompare(b.name))
			.flatMap((entry): { path: string; kind: "file" | "folder" }[] => {
				const path = [...parts, entry.name].join("/");
				if (!checkRelativePath(path).ok) return [];
				if (entry.isDirectory()) return [{ path, kind: "folder" as const }];
				return entry.isFile() ? [{ path, kind: "file" as const }] : [];
			})
			.slice(0, MAX_ENTRIES);
	}

	/** Literal text, any case. No pattern: a pattern can be made to run for ever. */
	async search(
		text: string,
		raw: string,
	): Promise<{ path: string; line: number; text: string }[]> {
		const needle = text.toLowerCase();
		const queue = [this.#check(raw, "read")];
		const out: { path: string; line: number; text: string }[] = [];
		let files = 0;
		for (
			let parts = queue.shift();
			parts !== undefined;
			parts = queue.shift()
		) {
			for (const entry of await this.#entries(parts).catch(() => [])) {
				if (entry.kind === "folder") {
					if (!SKIP.has(entry.path.split("/").at(-1) ?? ""))
						queue.push(entry.path.split("/"));
					continue;
				}
				if (++files > MAX_SEARCH_FILES) return out;
				const body = await this.read(entry.path).catch(() => "");
				for (const [i, line] of body.split("\n").entries()) {
					if (!line.toLowerCase().includes(needle)) continue;
					out.push({
						path: entry.path,
						line: i + 1,
						text: line.slice(0, MAX_LINE),
					});
					if (out.length >= MAX_MATCHES) return out;
				}
			}
		}
		return out;
	}
}
