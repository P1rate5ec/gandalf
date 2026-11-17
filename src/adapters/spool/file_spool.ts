import { mkdir, open, stat } from "node:fs/promises";
import { join } from "node:path";
import { readHeldTails } from "./held_tails.js";
import { hardLinkProblem } from "./link_check.js";
import type {
	CorruptSpoolLine,
	LeadSpool,
	SpoolCompaction,
	SpoolPurge,
	SpoolReadResult,
	SpoolRecord,
} from "./port.js";
import { lockHolder, type RewriteLockHolder } from "./rewrite_lock.js";
import {
	DIR_MODE,
	FILE_MODE,
	readIfExists,
	SpoolSidecars,
} from "./sidecars.js";
import {
	covers,
	lineOf,
	parseLine,
	supersedes,
	wholeLines,
} from "./spool_lines.js";
import { rewriteSpool } from "./spool_rewrite.js";
import { type SpoolStartLockResult, takeSpoolStartLock } from "./start_lock.js";

const SPOOL_FILE = "leads.jsonl";
const NEWLINE = 0x0a;
/** An append whose file is replaced under it this many times in a row gives up (and throws). */
const MAX_APPEND_ATTEMPTS = 5;

/**
 * The line to apply among one spool_id's pending lines: the highest attempt number (the later
 * line on a tie); with no attempt numbers, the last line (Part N).
 */
function newest(lines: readonly ValidLine[]): ValidLine | undefined {
	let best: ValidLine | undefined;
	for (const line of lines) {
		const attempt = line.record.attempt;
		if (best === undefined) best = line;
		else if (attempt === undefined) {
			if (best.record.attempt === undefined) best = line;
		} else if ((best.record.attempt ?? 0) <= attempt) best = line;
	}
	return best;
}

/** A valid line of the file: its record, its content digest and where it is. */
interface ValidLine {
	line_number: number;
	text: string;
	record: SpoolRecord;
	digest: string;
}

/**
 * Append-only JSONL spool in a directory chosen by the caller (R-13; Task 13c, D-024).
 *
 * - append: one fsync'd O_APPEND write per record, after a line break when the file ends in a
 *   torn line (R13B-7); then the path is checked to still name the file written to, and the
 *   record is written again when a rewrite replaced it meanwhile (R13B-2). Never waits on a
 *   rewrite.
 * - readPending: per spool_id, the newest valid record whose content was not applied: the
 *   highest attempt number, or with none the last line (Part N; round 2, OR-1). Applied means
 *   its digest is in applied.json (sidecars.ts), so a later attempt for an imported call is
 *   handed out again until its own content is applied (R13B-1). The whole lines a held file
 *   keeps past its offset are read too, read only (held_tails.ts; OR-3).
 * - markReplayed: marks applied the content each id was handed as by this instance's last read,
 *   plus earlier lines of that id the handed record covers (spool_lines.ts `covers`). An id this
 *   instance did not hand out marks every line of that id now in the file (direct use).
 * - compact / purgeOlderThan: one rewrite (spool_rewrite.ts) that removes only lines whose own
 *   content is applied, under the rewriters' lock; a rewrite already in progress makes the
 *   other skip. Corrupt lines are always kept.
 */
export class FileLeadSpool implements LeadSpool {
	private readonly spoolPath: string;
	private readonly sidecars: SpoolSidecars;
	private queue: Promise<unknown> = Promise.resolve();
	/** Writes queued or running (SB-1 fix round 1, review SBR-2). */
	private queued = 0;
	/** Set by sealWrites: every later write is refused. */
	private sealed = false;
	/** Per spool_id handed out by the last readPending: the digests applying it applies. */
	private handed: Map<string, string[]> | undefined;

	constructor(private readonly directory: string) {
		this.spoolPath = join(directory, SPOOL_FILE);
		this.sidecars = new SpoolSidecars(directory);
	}

	/** Start-up check: a message when the directory's file system cannot make hard links. */
	startupProblem(): Promise<string | undefined> {
		return hardLinkProblem(this.directory);
	}

	/** Sweep SB-1: the brain's exclusive start-up lock on this directory (start_lock.ts). */
	takeStartLock(): Promise<SpoolStartLockResult> {
		return takeSpoolStartLock(this.directory);
	}

	/** SBR-2: resolves once no write of this instance is queued or running (later ones included). */
	async idle(): Promise<void> {
		while (this.queued > 0) await this.queue;
	}

	/**
	 * SBR-2: when no write is queued or running, refuses every later write and returns true, so
	 * no write of this instance can land after it (the brain then releases its start-up lock);
	 * otherwise changes nothing and returns false.
	 */
	sealWrites(): boolean {
		if (this.queued > 0) return false;
		this.sealed = true;
		return true;
	}

	append(record: SpoolRecord): Promise<void> {
		const line = Buffer.from(lineOf(record), "utf8");
		return this.serialize(async () => {
			await mkdir(this.directory, { recursive: true, mode: DIR_MODE });
			for (let attempt = 0; attempt < MAX_APPEND_ATTEMPTS; attempt++)
				if (await this.appendOnce(line)) return;
			throw new Error("spool file kept being replaced during the append");
		});
	}

	/** One write; true when the path still names the file written to after the fsync. */
	private async appendOnce(line: Buffer): Promise<boolean> {
		const handle = await open(this.spoolPath, "a+", FILE_MODE);
		try {
			const written = await handle.stat();
			let bytes = line;
			if (written.size > 0) {
				const last = Buffer.alloc(1);
				await handle.read(last, 0, 1, written.size - 1);
				if (last[0] !== NEWLINE)
					bytes = Buffer.concat([Buffer.from("\n"), line]);
			}
			await handle.appendFile(bytes);
			await handle.sync();
			const now = await stat(this.spoolPath).catch(() => undefined);
			return (
				now !== undefined && now.ino === written.ino && now.dev === written.dev
			);
		} finally {
			await handle.close();
		}
	}

	/**
	 * Per spool_id, the record to apply: the newest attempt not yet applied (a line with no
	 * attempt number: the last such line), from the spool file and, read only, from the whole
	 * lines held past a held file's offset (OP-14: a rewrite that died after its rename). Earlier
	 * lines the record covers or supersedes are applied with it.
	 */
	async readPending(): Promise<SpoolReadResult> {
		// Both sidecars are read so a damaged one is an error here, not a silent re-hand.
		await this.sidecars.readReplayed();
		const applied = await this.sidecars.readApplied();
		const { valid, corrupt_lines } = await this.readLines();
		for (const held of await readHeldTails(this.directory, this.spoolPath)) {
			const parsed = parseLine(held.text);
			if (parsed.ok) valid.push({ line_number: 0, text: held.text, ...parsed });
			else
				corrupt_lines.push({
					line_number: held.line_number,
					reason: `in held file ${held.file}: ${parsed.reason}`,
				});
		}
		const byId = new Map<string, ValidLine[]>();
		for (const line of valid) {
			const list = byId.get(line.record.spool_id) ?? [];
			list.push(line);
			byId.set(line.record.spool_id, list);
		}
		const records: SpoolRecord[] = [];
		const handed = new Map<string, string[]>();
		for (const [id, lines] of byId) {
			const done = applied.get(id) ?? new Set<string>();
			const pending = lines.filter((line) => !done.has(line.digest));
			const chosen = newest(pending);
			if (chosen === undefined) continue;
			records.push(chosen.record);
			const digests = new Set([chosen.digest]);
			for (const line of pending)
				if (
					covers(chosen.record, line.record) ||
					supersedes(chosen.record, line.record)
				)
					digests.add(line.digest);
			handed.set(id, [...digests]);
		}
		this.handed = handed;
		return { records, corrupt_lines };
	}

	/** OP-14c: who holds the rewrite lock (for the operator), or undefined when none does. */
	rewriteLockHolder(): Promise<RewriteLockHolder | undefined> {
		return lockHolder(this.directory);
	}

	markReplayed(spool_ids: string[]): Promise<void> {
		return this.serialize(async () => {
			const marks = new Map<string, string[]>();
			const unread = spool_ids.filter((id) => !this.handed?.has(id));
			const inFile = unread.length === 0 ? [] : (await this.readLines()).valid;
			for (const id of spool_ids) {
				const handed = this.handed?.get(id);
				marks.set(
					id,
					handed ??
						inFile
							.filter((line) => line.record.spool_id === id)
							.map((line) => line.digest),
				);
			}
			await this.sidecars.mark(marks);
		});
	}

	/** Removes the lines whose content was applied (corrupt lines are kept). */
	compact(): Promise<SpoolCompaction> {
		return this.serialize(async () => {
			this.handed = undefined;
			const applied = await this.sidecars.readApplied();
			const outcome = await rewriteSpool(this.directory, (lines) => {
				const kept: string[] = [];
				let removed = 0;
				for (const text of lines) {
					const parsed = parseLine(text);
					const isApplied =
						parsed.ok &&
						applied.get(parsed.record.spool_id)?.has(parsed.digest) === true;
					if (isApplied) removed++;
					else if (text !== "") kept.push(text);
				}
				return { kept, removed, result: removed };
			});
			if (outcome.status === "skipped") return { removed: 0, skipped: true };
			if (outcome.status === "rewritten") await this.pruneSidecars();
			return { removed: outcome.result, skipped: false };
		});
	}

	/**
	 * O-6: removes applied records recorded before `cutoff`, through the same rewrite as
	 * `compact`. A record never applied is the only copy of an outage lead: kept however old and
	 * counted with the oldest `recorded_at`. Unreadable lines are kept and counted. A dry run
	 * reads only.
	 */
	purgeOlderThan(
		cutoff: Date,
		options: { dry_run: boolean },
	): Promise<SpoolPurge> {
		return this.serialize(async () => {
			const applied = await this.sidecars.readApplied();
			const judge = (lines: readonly string[]) => {
				const result: SpoolPurge = {
					removed_replayed: 0,
					kept_unreplayed: 0,
					oldest_unreplayed_at: null,
					corrupt_kept: 0,
					skipped: false,
				};
				const kept: string[] = [];
				let oldest = Number.POSITIVE_INFINITY;
				for (const text of lines) {
					if (text === "") continue;
					const parsed = parseLine(text);
					if (!parsed.ok) {
						result.corrupt_kept++;
						kept.push(text);
						continue;
					}
					const { record, digest } = parsed;
					const at = Date.parse(record.recorded_at);
					if (applied.get(record.spool_id)?.has(digest) !== true) {
						result.kept_unreplayed++;
						if (at < oldest) {
							oldest = at;
							result.oldest_unreplayed_at = record.recorded_at;
						}
						kept.push(text);
					} else if (at < cutoff.getTime()) result.removed_replayed++;
					else kept.push(text);
				}
				return { kept, removed: result.removed_replayed, result };
			};
			if (options.dry_run) {
				const text = (await readIfExists(this.spoolPath)) ?? "";
				const { lines, partial } = wholeLines(text);
				return judge([...lines.map((l) => l.text), partial]).result;
			}
			const outcome = await rewriteSpool(this.directory, judge);
			if (outcome.status === "skipped")
				return {
					removed_replayed: 0,
					kept_unreplayed: 0,
					oldest_unreplayed_at: null,
					corrupt_kept: 0,
					skipped: true,
				};
			if (outcome.status === "rewritten") await this.pruneSidecars();
			return outcome.result;
		});
	}

	/** After a rewrite: sidecar entries only for ids still in the file. */
	private async pruneSidecars(): Promise<void> {
		const { valid } = await this.readLines();
		await this.sidecars.prune(new Set(valid.map((l) => l.record.spool_id)));
	}

	/** The file's lines: valid records and corrupt lines (a trailing partial line is corrupt). */
	private async readLines(): Promise<{
		valid: ValidLine[];
		corrupt_lines: CorruptSpoolLine[];
	}> {
		const text = await readIfExists(this.spoolPath);
		const valid: ValidLine[] = [];
		const corrupt_lines: CorruptSpoolLine[] = [];
		if (text === undefined) return { valid, corrupt_lines };
		const { lines, partial } = wholeLines(text);
		const all =
			partial === ""
				? lines
				: [...lines, { line_number: lines.length + 1, text: partial }];
		for (const { line_number, text: line } of all) {
			if (line === "") continue;
			const parsed = parseLine(line);
			if (parsed.ok)
				valid.push({
					line_number,
					text: line,
					record: parsed.record,
					digest: parsed.digest,
				});
			else corrupt_lines.push({ line_number, reason: parsed.reason });
		}
		return { valid, corrupt_lines };
	}

	private serialize<T>(task: () => Promise<T>): Promise<T> {
		if (this.sealed)
			return Promise.reject(
				new Error("the spool takes no more writes (sealed at shutdown)"),
			);
		this.queued++;
		const run = this.queue.then(task, task).finally(() => {
			this.queued--;
		});
		this.queue = run.catch(() => undefined);
		return run;
	}
}
