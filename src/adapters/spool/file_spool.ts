import type { Stats } from "node:fs";
import { mkdir, open, readFile, rename, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type {
	CorruptSpoolLine,
	LeadSpool,
	SpoolCompaction,
	SpoolPurge,
	SpoolReadResult,
	SpoolRecord,
} from "./port.js";

const spoolRecordSchema = z.object({
	spool_id: z.uuid(),
	recorded_at: z.iso.datetime(),
	call: z.object({
		provider: z.string(),
		provider_call_id: z.string(),
		from_e164: z.string().nullable(),
		to_e164: z.string().nullable(),
	}),
	captured: z.object({
		name: z.string().optional(),
		phone: z.string().optional(),
		email: z.string().optional(),
		address: z.string().optional(),
		need_summary: z.string().optional(),
	}),
	turns: z.array(
		z.object({ role: z.enum(["caller", "assistant"]), text: z.string() }),
	),
	reason: z.string(),
	// Task 13b Part I: optional; any value but a boolean makes the line corrupt.
	urgent: z.boolean().optional(),
	// Task 13b Part Q: optional; any value but a boolean makes the line corrupt.
	simulated: z.boolean().optional(),
});
const replayedSchema = z.array(z.uuid());

const SPOOL_FILE = "leads.jsonl";
const REPLAYED_FILE = "replayed.json";
const FILE_MODE = 0o600;

/**
 * Append-only JSONL spool in a directory chosen by the caller. One fsync'd append
 * per record; replayed ids live in a sidecar written atomically (temp then rename).
 * Writes from one process are serialized; each record is a single O_APPEND write.
 */
export class FileLeadSpool implements LeadSpool {
	private readonly spoolPath: string;
	private readonly replayedPath: string;
	private queue: Promise<unknown> = Promise.resolve();
	/** Task 13b Part P: what the last readPending read, and the ids it handed out. */
	private lastRead: { text: string; handed: Set<string> } | undefined;
	/** Ids marked replayed since that read. */
	private markedSinceRead = new Set<string>();

	constructor(private readonly directory: string) {
		this.spoolPath = join(directory, SPOOL_FILE);
		this.replayedPath = join(directory, REPLAYED_FILE);
	}

	append(record: SpoolRecord): Promise<void> {
		const line = `${JSON.stringify(spoolRecordSchema.parse(record))}\n`;
		return this.serialize(async () => {
			await mkdir(this.directory, { recursive: true, mode: 0o700 });
			const handle = await open(this.spoolPath, "a", FILE_MODE);
			try {
				await handle.appendFile(line, "utf8");
				await handle.sync();
			} finally {
				await handle.close();
			}
		});
	}

	async readPending(): Promise<SpoolReadResult> {
		const replayed = new Set(await this.readReplayed());
		const text = await readIfExists(this.spoolPath);
		// Task 13b Part N: every attempt for a call shares its spool_id and later ones carry more
		// (more turns, `urgent`), so the LAST valid record for an id is the record.
		const byId = new Map<string, SpoolRecord>();
		const corrupt_lines: CorruptSpoolLine[] = [];
		this.markedSinceRead = new Set();
		if (text === undefined) {
			this.lastRead = { text: "", handed: new Set() };
			return { records: [], corrupt_lines };
		}
		const lines = text.split("\n");
		lines.forEach((line, index) => {
			if (line === "") return;
			const line_number = index + 1;
			let parsed: unknown;
			try {
				parsed = JSON.parse(line);
			} catch {
				corrupt_lines.push({ line_number, reason: "not valid JSON" });
				return;
			}
			const result = spoolRecordSchema.safeParse(parsed);
			if (!result.success) {
				const fields = result.error.issues.map(
					(i) => i.path.join(".") || "(record)",
				);
				corrupt_lines.push({
					line_number,
					reason: `does not match the spool record schema: ${[...new Set(fields)].join(", ")}`,
				});
				return;
			}
			const record = result.data as SpoolRecord;
			byId.set(record.spool_id, record);
		});
		// Task 13b Part P: an imported id stays hidden unless its record is urgent: a later,
		// urgent attempt for an imported call still matters (replay applies the urgent step,
		// exactly once through its import audit). `urgent` only ever turns on within a call.
		const records = [...byId.values()].filter(
			(r) => !replayed.has(r.spool_id) || r.urgent === true,
		);
		this.lastRead = { text, handed: new Set(records.map((r) => r.spool_id)) };
		return { records, corrupt_lines };
	}

	markReplayed(spool_ids: string[]): Promise<void> {
		return this.serialize(async () => {
			for (const id of spool_ids) this.markedSinceRead.add(id);
			const merged = [
				...new Set([...(await this.readReplayed()), ...spool_ids]),
			];
			await mkdir(this.directory, { recursive: true, mode: 0o700 });
			await this.writeReplayed(merged);
		});
	}

	/**
	 * Removes replayed records from leads.jsonl: temp file (0600), fsync, atomic
	 * rename, then the sidecar entries for the removed records are cleared.
	 *
	 * Crash safety. The order is: replay commits its import and audit row, then
	 * markReplayed writes the sidecar, then this compaction. If the process dies
	 * between the import commit and compaction, the records are still in the
	 * file; the next run skips each one by its idempotency key (the spool_id audit
	 * row, or the sidecar) and compacts them then. A crash during compaction
	 * leaves either the old file (rename not reached) or the new one (rename is
	 * atomic); the stale sidecar ids are harmless and are cleared on the next run.
	 *
	 * Concurrency. In-process writes are serialized. Another process appending
	 * (the brain during an outage) is not locked out: the file is re-checked just
	 * before the rename and compaction is skipped if it changed. A window of a few
	 * microseconds between that check and the rename remains; run the replay while
	 * the database is back and the brain is not taking spool writes.
	 *
	 * Task 13b Part P: only the lines the last readPending read can be removed (whole lines up
	 * to its last line break); anything appended since stays, verbatim, for the next run. An id
	 * that read handed out and that was not marked since (its replay failed) is kept too. A file
	 * that no longer starts with what was read was rewritten meanwhile: nothing is removed.
	 * Without a read on this instance the whole file counts as read (as before).
	 */
	compact(): Promise<SpoolCompaction> {
		return this.serialize(async () => {
			const read = this.lastRead;
			const marked = this.markedSinceRead;
			this.lastRead = undefined;
			this.markedSinceRead = new Set();
			const before = await statIfExists(this.spoolPath);
			if (before === undefined) return { removed: 0, skipped: false };
			const text = await readFile(this.spoolPath, "utf8");
			if (read !== undefined && !text.startsWith(read.text))
				return { removed: 0, skipped: true };
			const cut =
				read === undefined ? text.length : read.text.lastIndexOf("\n") + 1;
			const replayed = new Set(await this.readReplayed());
			const removable = (id: string): boolean =>
				replayed.has(id) && !(read?.handed.has(id) === true && !marked.has(id));
			const kept: string[] = [];
			let removed = 0;
			for (const line of text.slice(0, cut).split("\n")) {
				if (line === "") continue;
				if (removable(spoolIdOf(line))) removed++;
				else kept.push(line);
			}
			kept.push(
				...text
					.slice(cut)
					.split("\n")
					.filter((line) => line !== ""),
			);
			if (removed === 0) return { removed: 0, skipped: false };
			if (!(await this.replaceSpool(before, kept)))
				return { removed: 0, skipped: true };
			await this.writeReplayed(
				[...replayed].filter((id) => keptIds(kept).has(id)),
			);
			return { removed, skipped: false };
		});
	}

	/**
	 * O-6: removes imported records (listed in the sidecar) recorded before `cutoff`,
	 * through the same rewrite as `compact`, then drops their ids from the sidecar.
	 * A record never imported is the only copy of an outage lead: it is kept however
	 * old, and counted with the oldest `recorded_at`. Unreadable lines are kept and
	 * counted. A dry run reads only.
	 */
	purgeOlderThan(
		cutoff: Date,
		options: { dry_run: boolean },
	): Promise<SpoolPurge> {
		return this.serialize(async () => {
			const result: SpoolPurge = {
				removed_replayed: 0,
				kept_unreplayed: 0,
				oldest_unreplayed_at: null,
				corrupt_kept: 0,
				skipped: false,
			};
			const before = await statIfExists(this.spoolPath);
			if (before === undefined) return result;
			const text = await readFile(this.spoolPath, "utf8");
			const replayed = new Set(await this.readReplayed());
			const kept: string[] = [];
			const removed = new Set<string>();
			let oldest = Number.POSITIVE_INFINITY;
			for (const line of text.split("\n")) {
				if (line === "") continue;
				const record = parseRecord(line);
				const at =
					record === undefined ? Number.NaN : Date.parse(record.recorded_at);
				if (record === undefined) {
					result.corrupt_kept++;
				} else if (!replayed.has(record.spool_id)) {
					result.kept_unreplayed++;
					if (at < oldest) {
						oldest = at;
						result.oldest_unreplayed_at = record.recorded_at;
					}
				} else if (at < cutoff.getTime()) {
					removed.add(record.spool_id);
					result.removed_replayed++;
					continue;
				}
				kept.push(line);
			}
			if (options.dry_run || result.removed_replayed === 0) return result;
			if (!(await this.replaceSpool(before, kept)))
				return { ...result, removed_replayed: 0, skipped: true };
			await this.writeReplayed([...replayed].filter((id) => !removed.has(id)));
			return result;
		});
	}

	/**
	 * Replaces leads.jsonl with `kept`: temp file (0600), fsync, then a size-and-mtime
	 * re-check against `before` and an atomic rename. False, with nothing changed,
	 * when the file changed meanwhile.
	 */
	private async replaceSpool(
		before: Stats,
		kept: readonly string[],
	): Promise<boolean> {
		const temp = `${this.spoolPath}.${process.pid}.tmp`;
		const handle = await open(temp, "w", FILE_MODE);
		try {
			await handle.writeFile(kept.map((line) => `${line}\n`).join(""), "utf8");
			await handle.sync();
		} finally {
			await handle.close();
		}
		const now = await stat(this.spoolPath);
		if (now.size !== before.size || now.mtimeMs !== before.mtimeMs) {
			await unlink(temp).catch(() => undefined);
			return false;
		}
		try {
			await rename(temp, this.spoolPath);
		} catch (error) {
			await unlink(temp).catch(() => undefined);
			throw error;
		}
		return true;
	}

	private async writeReplayed(ids: string[]): Promise<void> {
		const temp = `${this.replayedPath}.${process.pid}.tmp`;
		const handle = await open(temp, "w", FILE_MODE);
		try {
			await handle.writeFile(JSON.stringify(ids), "utf8");
			await handle.sync();
		} finally {
			await handle.close();
		}
		try {
			await rename(temp, this.replayedPath);
		} catch (error) {
			await unlink(temp).catch(() => undefined);
			throw error;
		}
	}

	private async readReplayed(): Promise<string[]> {
		const text = await readIfExists(this.replayedPath);
		if (text === undefined) return [];
		try {
			return replayedSchema.parse(JSON.parse(text));
		} catch (cause) {
			// Treating a damaged sidecar as empty would replay every lead twice.
			throw new Error(
				`spool replayed-ids file is unreadable (${REPLAYED_FILE})`,
				{ cause },
			);
		}
	}

	private serialize<T>(task: () => Promise<T>): Promise<T> {
		const run = this.queue.then(task, task);
		this.queue = run.catch(() => undefined);
		return run;
	}
}

async function readIfExists(path: string): Promise<string | undefined> {
	try {
		return await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

async function statIfExists(path: string) {
	try {
		return await stat(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

/** The record on a schema-valid line; undefined for a corrupt line (which is always kept). */
function parseRecord(line: string): SpoolRecord | undefined {
	try {
		const parsed = spoolRecordSchema.safeParse(JSON.parse(line));
		return parsed.success ? (parsed.data as SpoolRecord) : undefined;
	} catch {
		return undefined;
	}
}

/** The spool_id of a schema-valid record line; "" for a corrupt line (which is always kept). */
function spoolIdOf(line: string): string {
	return parseRecord(line)?.spool_id ?? "";
}

function keptIds(lines: readonly string[]): Set<string> {
	return new Set(lines.map(spoolIdOf).filter((id) => id !== ""));
}
