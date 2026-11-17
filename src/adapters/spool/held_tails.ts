import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

/*
 * Task 13c round 2 (OR-3, OP-14): the whole lines a held file keeps past its recorded offset.
 *
 * A rewrite links the old spool file as `leads.held.<token>.<offset>` before its commit rename
 * and copies the old file's tail after it. A rewrite that died between the two leaves records
 * that exist only in the held file. The next rewrite folds them back, but only once it holds the
 * lock, which a lock that cannot be proven dead never gives. So replay reads them here, read
 * only: nothing is moved, removed or written, and a line still being written (no line break
 * yet) is not read. A held file that is still the spool file itself (its rewrite died before the
 * rename) holds nothing the spool file does not.
 */

export const HELD_PREFIX = "leads.held.";

export interface HeldLine {
	/** The held file's name (no caller data: a token and an offset). */
	file: string;
	/** 1-based, counted from the held file's offset. */
	line_number: number;
	text: string;
}

function isMissing(error: unknown): boolean {
	return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/** The held files' whole lines past their offsets, oldest name first; none when there is no directory. */
export async function readHeldTails(
	directory: string,
	spoolPath: string,
): Promise<HeldLine[]> {
	let names: string[];
	try {
		names = await readdir(directory);
	} catch (error) {
		if (isMissing(error)) return [];
		throw error;
	}
	const current = await stat(spoolPath).catch(() => undefined);
	const out: HeldLine[] = [];
	for (const name of names.filter((n) => n.startsWith(HELD_PREFIX)).sort()) {
		const offset = Number(name.split(".").at(-1));
		if (!Number.isSafeInteger(offset) || offset < 0) continue;
		let handle: Awaited<ReturnType<typeof open>>;
		try {
			handle = await open(join(directory, name), "r");
		} catch (error) {
			// A rewrite that finished meanwhile removed it: its lines are in the spool file.
			if (isMissing(error)) continue;
			throw error;
		}
		try {
			const held = await handle.stat();
			if (
				current !== undefined &&
				current.ino === held.ino &&
				current.dev === held.dev
			)
				continue;
			if (held.size <= offset) continue;
			const bytes = Buffer.alloc(held.size - offset);
			let read = 0;
			while (read < bytes.length) {
				const { bytesRead } = await handle.read(
					bytes,
					read,
					bytes.length - read,
					offset + read,
				);
				if (bytesRead === 0) break;
				read += bytesRead;
			}
			if (read === 0) continue;
			const whole = bytes.subarray(0, bytes.lastIndexOf(0x0a, read - 1) + 1);
			whole
				.toString("utf8")
				.split("\n")
				.slice(0, -1)
				.forEach((text, index) => {
					if (text !== "")
						out.push({ file: name, line_number: index + 1, text });
				});
		} finally {
			await handle.close();
		}
	}
	return out;
}
