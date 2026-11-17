import type { FileHandle } from "node:fs/promises";
import {
	link,
	open,
	readdir,
	readFile,
	rename,
	stat,
	unlink,
} from "node:fs/promises";
import { join } from "node:path";
import { HELD_PREFIX } from "./held_tails.js";
import {
	acquireRewriteLock,
	holdsRewriteLock,
	type RewriteLock,
	releaseRewriteLock,
} from "./rewrite_lock.js";
import { FILE_MODE } from "./sidecars.js";

/*
 * Task 13c (R13B-2, R13C-1, R13C-5, OP-3, OP-6b): one rewrite of leads.jsonl (compaction or purge)
 * that never loses a line another process appended.
 *
 * Under the rewriters' lock (rewrite_lock.ts):
 *  1. leftovers of a dead rewriter are folded back (below);
 *  2. the file is opened (the handle keeps its inode) and read; the snapshot is cut at its last
 *     line break, so a line still being written is never judged or split;
 *  3. `decide` picks the whole lines to keep; nothing to remove ends the rewrite here;
 *  4. the kept lines go to a temp file of this rewrite's own (O_APPEND, 0600, fsync);
 *  5. a hard link `leads.held.<token>.<cut>` to the old file records where the snapshot ended,
 *     so a crash after the rename cannot lose the old file's tail;
 *  6. the lock is checked again (still ours, same file), then the temp file is renamed over
 *     leads.jsonl (the commit point);
 *  7. everything the old file holds past the cut (appends that landed during 2 to 6) is copied
 *     to the new file through the old handle, whole lines only; a trailing part still being
 *     written is waited for briefly, and if it stays partial the held link is kept, renamed to
 *     the new offset, for the next rewrite to fold;
 *  8. the new file is fsynced and the held link removed.
 *
 * Appends (file_spool.ts) never wait on this: an append re-checks after its fsync that the path
 * still names the inode it wrote to, and writes again when it does not. A record may therefore
 * appear twice (the tail copy and the re-append); both lines have the same content, which
 * replay applies once and compaction removes together.
 *
 * Folding (step 1): a held link whose inode is still leads.jsonl's means its rewrite died before
 * the rename (nothing to do but remove it); otherwise its bytes past the recorded offset are
 * appended to leads.jsonl (whole lines; duplicates are harmless as above).
 */

const SPOOL_FILE = "leads.jsonl";
const TEMP_PREFIX = "leads.rewrite.";
const NEWLINE = 0x0a;
const TAIL_WAITS_MS = [5, 20, 50];

export interface RewriteDecision<T> {
	/** Whole lines (without line breaks) to keep, in order. */
	kept: string[];
	/** How many lines are removed; 0 ends the rewrite without touching the file. */
	removed: number;
	result: T;
}

export type RewriteOutcome<T> =
	| { status: "rewritten"; result: T }
	| { status: "unchanged"; result: T }
	| { status: "skipped" };

const sleep = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms));

function isMissing(error: unknown): boolean {
	return (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function statIfExists(path: string) {
	try {
		return await stat(path);
	} catch (error) {
		if (isMissing(error)) return undefined;
		throw error;
	}
}

/** Bytes of `handle` from `from` to its current end. */
async function readFrom(handle: FileHandle, from: number): Promise<Buffer> {
	const { size } = await handle.stat();
	if (size <= from) return Buffer.alloc(0);
	const buffer = Buffer.alloc(size - from);
	let offset = 0;
	while (offset < buffer.length) {
		const { bytesRead } = await handle.read(
			buffer,
			offset,
			buffer.length - offset,
			from + offset,
		);
		if (bytesRead === 0) break;
		offset += bytesRead;
	}
	return buffer.subarray(0, offset);
}

/** Whole lines of `source` past `from` appended to `target`; returns the offset copied to. */
async function copyTail(
	source: FileHandle,
	from: number,
	target: FileHandle,
): Promise<{ to: number; partial: boolean }> {
	let position = from;
	for (let wait = 0; ; wait++) {
		const bytes = await readFrom(source, position);
		const end = bytes.lastIndexOf(NEWLINE) + 1;
		if (end > 0) {
			await target.appendFile(bytes.subarray(0, end));
			position += end;
		}
		if (end === bytes.length) return { to: position, partial: false };
		const delay = TAIL_WAITS_MS[wait];
		if (delay === undefined) return { to: position, partial: true };
		await sleep(delay);
	}
}

/** Appends whole lines to leads.jsonl, after a line break if the file ends without one. */
async function appendLines(spoolPath: string, bytes: Buffer): Promise<void> {
	if (bytes.length === 0) return;
	const handle = await open(spoolPath, "a+", FILE_MODE);
	try {
		const { size } = await handle.stat();
		let prefix = Buffer.alloc(0);
		if (size > 0) {
			const last = Buffer.alloc(1);
			await handle.read(last, 0, 1, size - 1);
			if (last[0] !== NEWLINE) prefix = Buffer.from("\n");
		}
		await handle.appendFile(Buffer.concat([prefix, bytes]));
		await handle.sync();
	} finally {
		await handle.close();
	}
}

/** Step 1: held links and temp files a dead rewrite left (the lock is ours, so none is live). */
async function foldLeftovers(directory: string, spoolPath: string) {
	const names = await readdir(directory);
	for (const name of names) {
		const path = join(directory, name);
		if (name.startsWith(TEMP_PREFIX)) {
			await unlink(path).catch(() => undefined);
			continue;
		}
		if (!name.startsWith(HELD_PREFIX)) continue;
		const offset = Number(name.split(".").at(-1));
		const held = await statIfExists(path);
		if (held === undefined) continue;
		const current = await statIfExists(spoolPath);
		const sameFile =
			current !== undefined &&
			current.ino === held.ino &&
			current.dev === held.dev;
		if (!sameFile && Number.isSafeInteger(offset) && offset >= 0) {
			const handle = await open(path, "r");
			try {
				const bytes = await readFrom(handle, offset);
				const end = bytes.lastIndexOf(NEWLINE) + 1;
				// A part that never got its line break is kept as it is (a torn line for a person).
				const whole =
					end === bytes.length
						? bytes
						: Buffer.concat([bytes, Buffer.from("\n")]);
				await appendLines(spoolPath, whole);
			} finally {
				await handle.close();
			}
		}
		await unlink(path).catch(() => undefined);
	}
}

/**
 * Rewrites leads.jsonl in `directory` with the lines `decide` keeps. "skipped" (nothing
 * changed) when another rewriter holds the lock or the file was replaced outside it.
 */
export async function rewriteSpool<T>(
	directory: string,
	decide: (lines: string[]) => RewriteDecision<T>,
): Promise<RewriteOutcome<T>> {
	const spoolPath = join(directory, SPOOL_FILE);
	// No directory, no spool: nothing to rewrite or fold.
	if ((await statIfExists(directory)) === undefined)
		return { status: "unchanged", result: decide([]).result };
	const lock = await acquireRewriteLock(directory);
	if (lock === undefined) return { status: "skipped" };
	try {
		await foldLeftovers(directory, spoolPath);
		return await rewriteHeld(directory, spoolPath, lock, decide);
	} finally {
		await releaseRewriteLock(lock);
	}
}

async function rewriteHeld<T>(
	directory: string,
	spoolPath: string,
	lock: RewriteLock,
	decide: (lines: string[]) => RewriteDecision<T>,
): Promise<RewriteOutcome<T>> {
	let old: FileHandle;
	try {
		old = await open(spoolPath, "r");
	} catch (error) {
		if (isMissing(error)) {
			const decision = decide([]);
			return { status: "unchanged", result: decision.result };
		}
		throw error;
	}
	try {
		const oldStat = await old.stat();
		// Read by path (the seam other tests watch), then checked to be the handle's file.
		const text = await readFile(spoolPath);
		const now = await statIfExists(spoolPath);
		if (now === undefined || now.ino !== oldStat.ino || now.dev !== oldStat.dev)
			return { status: "skipped" };
		const cut = text.lastIndexOf(NEWLINE) + 1;
		const lines = text
			.subarray(0, cut)
			.toString("utf8")
			.split("\n")
			.slice(0, -1);
		const decision = decide(lines);
		if (decision.removed === 0)
			return { status: "unchanged", result: decision.result };
		const temp = join(directory, `${TEMP_PREFIX}${lock.token}.tmp`);
		const held = join(directory, `${HELD_PREFIX}${lock.token}.${cut}`);
		const fresh = await open(temp, "ax", FILE_MODE);
		try {
			await fresh.appendFile(
				decision.kept.map((line) => `${line}\n`).join(""),
				"utf8",
			);
			await fresh.sync();
			await link(spoolPath, held);
			const before = await statIfExists(spoolPath);
			const stillOurs =
				(await holdsRewriteLock(lock)) &&
				before !== undefined &&
				before.ino === oldStat.ino &&
				before.dev === oldStat.dev;
			if (!stillOurs) {
				await unlink(held).catch(() => undefined);
				await unlink(temp).catch(() => undefined);
				return { status: "skipped" };
			}
			await rename(temp, spoolPath);
			const tail = await copyTail(old, cut, fresh);
			await fresh.sync();
			if (tail.partial)
				await rename(
					held,
					join(directory, `${HELD_PREFIX}${lock.token}.${tail.to}`),
				);
			else await unlink(held).catch(() => undefined);
			return { status: "rewritten", result: decision.result };
		} finally {
			await fresh.close();
		}
	} finally {
		await old.close();
	}
}
