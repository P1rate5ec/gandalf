import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

/*
 * The spool's two sidecar files, each written atomically (a temp file of its own, fsync, then a
 * rename), so two adapters, in one process or two, never share a temp name (R13B-8):
 * - replayed.json: the spool_ids marked replayed (kept for the operator and older tooling);
 * - applied.json (Task 13c): per spool_id, the digests of the record contents a run applied. A
 *   line is hidden from replay and removable from the file only when ITS digest is listed.
 * A damaged sidecar throws: treating it as empty would hand every applied record out again
 * (harmless, replay is idempotent) but hides a fault a person should see.
 */

const REPLAYED_FILE = "replayed.json";
const APPLIED_FILE = "applied.json";
export const FILE_MODE = 0o600;
export const DIR_MODE = 0o700;

const replayedSchema = z.array(z.uuid());
const appliedSchema = z.object({
	version: z.literal(1),
	applied: z.record(z.uuid(), z.array(z.string().regex(/^[0-9a-f]{64}$/))),
});

export type AppliedDigests = Map<string, Set<string>>;

export async function readIfExists(path: string): Promise<string | undefined> {
	try {
		return await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

async function writeAtomically(path: string, text: string): Promise<void> {
	const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
	const handle = await open(temp, "wx", FILE_MODE);
	try {
		await handle.writeFile(text, "utf8");
		await handle.sync();
	} finally {
		await handle.close();
	}
	try {
		await rename(temp, path);
	} catch (error) {
		await unlink(temp).catch(() => undefined);
		throw error;
	}
}

export class SpoolSidecars {
	private readonly replayedPath: string;
	private readonly appliedPath: string;

	constructor(private readonly directory: string) {
		this.replayedPath = join(directory, REPLAYED_FILE);
		this.appliedPath = join(directory, APPLIED_FILE);
	}

	async readReplayed(): Promise<string[]> {
		const text = await readIfExists(this.replayedPath);
		if (text === undefined) return [];
		try {
			return replayedSchema.parse(JSON.parse(text));
		} catch (cause) {
			throw new Error(
				`spool replayed-ids file is unreadable (${REPLAYED_FILE})`,
				{ cause },
			);
		}
	}

	async readApplied(): Promise<AppliedDigests> {
		const text = await readIfExists(this.appliedPath);
		const out: AppliedDigests = new Map();
		if (text === undefined) return out;
		let parsed: z.infer<typeof appliedSchema>;
		try {
			parsed = appliedSchema.parse(JSON.parse(text));
		} catch (cause) {
			throw new Error(
				`spool applied-records file is unreadable (${APPLIED_FILE})`,
				{ cause },
			);
		}
		for (const [id, digests] of Object.entries(parsed.applied))
			out.set(id, new Set(digests));
		return out;
	}

	async writeReplayed(ids: readonly string[]): Promise<void> {
		await mkdir(this.directory, { recursive: true, mode: DIR_MODE });
		await writeAtomically(this.replayedPath, JSON.stringify([...ids]));
	}

	async writeApplied(applied: AppliedDigests): Promise<void> {
		await mkdir(this.directory, { recursive: true, mode: DIR_MODE });
		const out: Record<string, string[]> = {};
		for (const [id, digests] of applied)
			if (digests.size > 0) out[id] = [...digests].sort();
		await writeAtomically(
			this.appliedPath,
			JSON.stringify({ version: 1, applied: out }),
		);
	}

	/** Adds marks: the digests to applied.json, the ids to replayed.json. */
	async mark(marks: ReadonlyMap<string, readonly string[]>): Promise<void> {
		if (marks.size === 0) return;
		const applied = await this.readApplied();
		for (const [id, digests] of marks) {
			const set = applied.get(id) ?? new Set<string>();
			for (const digest of digests) set.add(digest);
			applied.set(id, set);
		}
		await this.writeApplied(applied);
		const replayed = await this.readReplayed();
		await this.writeReplayed([...new Set([...replayed, ...marks.keys()])]);
	}

	/** Drops the entries of ids no longer in the spool file (after a rewrite). */
	async prune(present: ReadonlySet<string>): Promise<void> {
		const applied = await this.readApplied();
		const replayed = await this.readReplayed();
		const keptApplied: AppliedDigests = new Map(
			[...applied].filter(([id]) => present.has(id)),
		);
		const keptReplayed = replayed.filter((id) => present.has(id));
		if (keptApplied.size !== applied.size) await this.writeApplied(keptApplied);
		if (keptReplayed.length !== replayed.length)
			await this.writeReplayed(keptReplayed);
	}
}
