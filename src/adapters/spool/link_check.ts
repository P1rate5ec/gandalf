import { link, mkdir, open, unlink } from "node:fs/promises";
import { join } from "node:path";
import { DIR_MODE, FILE_MODE } from "./sidecars.js";

/*
 * Task 13c round 2: the spool's rewrite holds the old file through a hard link (a held file) and
 * takes its lock with one, so a file system that cannot make hard links (some network and FAT
 * mounts) cannot compact or lock the spool safely. Checked once at start-up with a probe file of
 * no caller data; the probe and its link are removed either way.
 */

/** A clear message when `directory` cannot hold the spool's hard links; undefined when it can. */
export async function hardLinkProblem(
	directory: string,
): Promise<string | undefined> {
	const probe = join(directory, `.link-probe.${process.pid}.${Date.now()}`);
	const linked = `${probe}.link`;
	try {
		await mkdir(directory, { recursive: true, mode: DIR_MODE });
		const handle = await open(probe, "wx", FILE_MODE);
		await handle.close();
		await link(probe, linked);
		return undefined;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code ?? "unknown";
		return `spool: the spool directory's file system cannot make hard links (${code}). The spool's rewrite lock and held files need them: choose a SPOOL_DIR on a local file system (for example ext4, APFS or xfs).`;
	} finally {
		await unlink(linked).catch(() => undefined);
		await unlink(probe).catch(() => undefined);
	}
}
