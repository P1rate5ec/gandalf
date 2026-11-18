// Sweep SB-1: an exclusive start-up lock on the brain's spool directory. Two brain processes on one
// spool directory interleave lines under load, so a brain takes `brain.lock` in its spool
// directory when it starts, and a second brain on that directory is refused.
//
// - Taken atomically (exclusive create; never seen half written) with the holder facts the
//   rewrite lock uses: pid, host, a random token, the pid-namespace identity where the system has
//   one, and a start marker of the process where the system provides one (Linux).
// - Taken over only from a holder PROVABLY dead, by the rewrite lock's proof: the same host, the
//   same pid namespace, and the pid gone, or (where a start marker can be read) that pid now
//   being another process. Another host, another namespace, an unreadable lock, a pid that is
//   alive: never broken, refused.
// - Released only by its holder; a symbolic link at the lock path is refused and never followed.
//
// Driven through the lock file's contents. Linux-only identities cannot be made on this machine,
// so the start-marker rule is driven through an injected reader of a process's start marker.
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../../../src/adapters/spool/file_spool.js";
import { parseProcStatStartTime } from "../../../../src/adapters/spool/lock_file.js";
import {
	type SpoolStartLockResult,
	START_LOCK_FILE,
	takeSpoolStartLock,
} from "../../../../src/adapters/spool/start_lock.js";

const TOKEN = "33333333-3333-4333-8333-333333333333";
/** A pid no process can have (above the largest pid either system hands out). */
const GONE_PID = 999_999;
const FOREIGN_NAMESPACE = "pid:[4026539999]";

function thisNamespace(): string | undefined {
	if (process.platform !== "linux") return undefined;
	try {
		return readlinkSync("/proc/self/ns/pid");
	} catch {
		return undefined;
	}
}

let dir: string | undefined;
afterEach(() => {
	if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
	dir = undefined;
});

function freshDir(): string {
	dir = mkdtempSync(join(tmpdir(), "sb1-start-lock-"));
	return dir;
}

const lockPath = () => join(dir ?? "", START_LOCK_FILE);

/** A lock as another process would have written it: this host and namespace unless overridden. */
function lockOf(fields: Record<string, unknown>): string {
	const ns = thisNamespace();
	return JSON.stringify({
		pid: GONE_PID,
		host: hostname(),
		token: TOKEN,
		...(ns !== undefined ? { pid_namespace: ns } : {}),
		...fields,
	});
}

function held(result: SpoolStartLockResult) {
	if (result.status !== "held")
		throw new Error(`expected the lock, got ${JSON.stringify(result)}`);
	return result;
}

async function expectRefusedUntouched(
	content: string,
	reason: string,
): Promise<SpoolStartLockResult> {
	const d = freshDir();
	writeFileSync(join(d, START_LOCK_FILE), content, { mode: 0o600 });
	const result = await takeSpoolStartLock(d);
	expect(result.status).toBe("refused");
	expect(result.status === "refused" ? result.reason : undefined).toBe(reason);
	expect(readFileSync(lockPath(), "utf8"), "the lock was changed").toBe(
		content,
	);
	expect(readdirSync(d).sort()).toEqual([START_LOCK_FILE]);
	return result;
}

describe("SB-1 taking the start-up lock", () => {
	test("SB-1 an empty spool directory: the lock is taken, written whole with this process's facts, mode 0600, nothing else left in the directory", async () => {
		const d = freshDir();
		const result = held(await takeSpoolStartLock(d));
		expect(result.took_over).toBeUndefined();
		const content = JSON.parse(readFileSync(lockPath(), "utf8"));
		expect(content.pid).toBe(process.pid);
		expect(content.host).toBe(hostname());
		expect(content.token).toBe(result.lock.token);
		expect(content.pid_namespace).toBe(thisNamespace());
		if (process.platform === "linux")
			expect(typeof content.start_marker).toBe("string");
		expect(statSync(lockPath()).mode & 0o777).toBe(0o600);
		expect(readdirSync(d)).toEqual([START_LOCK_FILE]);
		await result.lock.release();
	});

	test("SB-1 a spool directory that does not exist yet is created and locked", async () => {
		const d = join(freshDir(), "nested", "spool");
		const result = held(await takeSpoolStartLock(d));
		expect(existsSync(join(d, START_LOCK_FILE))).toBe(true);
		await result.lock.release();
	});

	test("SB-1 the adapter's own entry point takes the same lock (FileLeadSpool.takeStartLock)", async () => {
		const d = freshDir();
		const result = held(await new FileLeadSpool(d).takeStartLock());
		expect(JSON.parse(readFileSync(lockPath(), "utf8")).token).toBe(
			result.lock.token,
		);
		await result.lock.release();
		expect(existsSync(lockPath())).toBe(false);
	});
});

describe("SB-1 a second brain is refused", () => {
	test("SB-1 the lock already held by this live process: a second take is refused as live, naming the pid and host; the first lock is untouched", async () => {
		const d = freshDir();
		const first = held(await takeSpoolStartLock(d));
		const before = readFileSync(lockPath(), "utf8");
		const second = await takeSpoolStartLock(d);
		expect(second).toEqual({
			status: "refused",
			reason: "live",
			holder: { pid: process.pid, host: hostname() },
		});
		expect(readFileSync(lockPath(), "utf8")).toBe(before);
		await first.lock.release();
	});

	test("SB-1 a holder on this host and namespace whose pid is alive (pid 1): refused as live, never broken", async () => {
		const result = await expectRefusedUntouched(lockOf({ pid: 1 }), "live");
		expect(result).toMatchObject({ holder: { pid: 1, host: hostname() } });
	});
});

describe("SB-1 a holder that cannot be proven dead is never broken", () => {
	test("SB-1 another host (pid gone): refused as unprovable, naming its pid and host", async () => {
		const result = await expectRefusedUntouched(
			lockOf({ host: "brain-container-7f3a" }),
			"unprovable",
		);
		expect(result).toMatchObject({
			holder: { pid: GONE_PID, host: "brain-container-7f3a" },
		});
	});

	test("SB-1 another pid namespace (same host, pid gone): refused as unprovable", async () => {
		await expectRefusedUntouched(
			lockOf({ pid_namespace: FOREIGN_NAMESPACE }),
			"unprovable",
		);
	});

	test("SB-1 a lock whose contents cannot be read (not JSON): refused as unreadable", async () => {
		await expectRefusedUntouched("{not json", "unreadable");
	});

	test("SB-1 an empty lock file (a holder that died while writing a lock of another kind): refused as unreadable", async () => {
		await expectRefusedUntouched("", "unreadable");
	});

	test("SB-1 a lock that is a directory: refused as unreadable, left in place", async () => {
		const d = freshDir();
		mkdirSync(join(d, START_LOCK_FILE));
		const result = await takeSpoolStartLock(d);
		expect(result).toEqual({ status: "refused", reason: "unreadable" });
		expect(lstatSync(lockPath()).isDirectory()).toBe(true);
	});

	test("SB-1 a start marker recorded but the pid's current marker cannot be read (pid alive): refused as live", async () => {
		const d = freshDir();
		const content = lockOf({ pid: 1, start_marker: "boot-a:100" });
		writeFileSync(join(d, START_LOCK_FILE), content);
		const result = await takeSpoolStartLock(d, {
			startMarkerOf: () => undefined,
		});
		expect(result).toMatchObject({ status: "refused", reason: "live" });
		expect(readFileSync(lockPath(), "utf8")).toBe(content);
	});

	test("SB-1 the same start marker as the live pid's: refused as live", async () => {
		const d = freshDir();
		const content = lockOf({ pid: 1, start_marker: "boot-a:100" });
		writeFileSync(join(d, START_LOCK_FILE), content);
		const result = await takeSpoolStartLock(d, {
			startMarkerOf: () => "boot-a:100",
		});
		expect(result).toMatchObject({ status: "refused", reason: "live" });
		expect(readFileSync(lockPath(), "utf8")).toBe(content);
	});

	test("SB-1 another host with a start marker that differs: still never broken (the marker is only read on this host)", async () => {
		const d = freshDir();
		const content = lockOf({
			pid: 1,
			host: "brain-container-7f3a",
			start_marker: "boot-a:100",
		});
		writeFileSync(join(d, START_LOCK_FILE), content);
		const result = await takeSpoolStartLock(d, {
			startMarkerOf: () => "boot-b:5",
		});
		expect(result).toMatchObject({ status: "refused", reason: "unprovable" });
		expect(readFileSync(lockPath(), "utf8")).toBe(content);
	});
});

describe("SB-1 a provably dead holder is taken over", () => {
	test("SB-1 same host and namespace, the pid gone: taken over, the old pid reported, the lock now this process's", async () => {
		const d = freshDir();
		writeFileSync(join(d, START_LOCK_FILE), lockOf({}));
		const result = held(await takeSpoolStartLock(d));
		expect(result.took_over).toEqual({ pid: GONE_PID });
		const content = JSON.parse(readFileSync(lockPath(), "utf8"));
		expect(content.pid).toBe(process.pid);
		expect(content.token).toBe(result.lock.token);
		expect(readdirSync(d)).toEqual([START_LOCK_FILE]);
		await result.lock.release();
	});

	test("SB-1 same host and namespace, the pid alive but now another process (a different start marker): taken over", async () => {
		const d = freshDir();
		writeFileSync(
			join(d, START_LOCK_FILE),
			lockOf({ pid: 1, start_marker: "boot-a:100" }),
		);
		const result = held(
			await takeSpoolStartLock(d, { startMarkerOf: () => "boot-a:200" }),
		);
		expect(result.took_over).toEqual({ pid: 1 });
		await result.lock.release();
	});

	test("SB-1 a lock naming THIS pid with a different start marker (an earlier process that had this pid): taken over", async () => {
		const d = freshDir();
		writeFileSync(
			join(d, START_LOCK_FILE),
			lockOf({ pid: process.pid, start_marker: "boot-old:1" }),
		);
		const result = held(
			await takeSpoolStartLock(d, { startMarkerOf: () => "boot-new:7" }),
		);
		expect(result.took_over).toEqual({ pid: process.pid });
		await result.lock.release();
	});
});

describe("SB-1 release", () => {
	test("SB-1 the holder's release removes the lock; a second release does nothing; the next take succeeds", async () => {
		const d = freshDir();
		const first = held(await takeSpoolStartLock(d));
		await first.lock.release();
		expect(existsSync(lockPath())).toBe(false);
		await first.lock.release();
		const next = held(await takeSpoolStartLock(d));
		expect(next.took_over).toBeUndefined();
		await next.lock.release();
	});

	test("SB-1 release never removes a lock this process does not hold (the file on disk names another token)", async () => {
		const d = freshDir();
		const mine = held(await takeSpoolStartLock(d));
		const other = lockOf({ pid: 1 });
		writeFileSync(lockPath(), other);
		await mine.lock.release();
		expect(readFileSync(lockPath(), "utf8")).toBe(other);
	});

	test("SB-1 release leaves a symbolic link put at the lock path alone", async () => {
		const d = freshDir();
		const mine = held(await takeSpoolStartLock(d));
		const target = join(d, "elsewhere.json");
		writeFileSync(target, readFileSync(lockPath()));
		rmSync(lockPath());
		symlinkSync(target, lockPath());
		await mine.lock.release();
		expect(lstatSync(lockPath()).isSymbolicLink()).toBe(true);
		expect(existsSync(target)).toBe(true);
	});
});

describe("SB-1 a symbolic link at the lock path is refused and never followed", () => {
	test("SB-1 a link to a file holding a dead holder's lock: refused as a link; neither the link nor its target changes", async () => {
		const d = freshDir();
		const target = join(d, "target.json");
		const content = lockOf({});
		writeFileSync(target, content);
		symlinkSync(target, join(d, START_LOCK_FILE));
		const result = await takeSpoolStartLock(d);
		expect(result).toEqual({ status: "refused", reason: "symlink" });
		expect(lstatSync(lockPath()).isSymbolicLink()).toBe(true);
		expect(readFileSync(target, "utf8")).toBe(content);
		expect(readdirSync(d).sort()).toEqual([START_LOCK_FILE, "target.json"]);
	});

	test("SB-1 a dangling link: refused as a link; nothing is created at its target", async () => {
		const d = freshDir();
		const target = join(d, "absent.json");
		symlinkSync(target, join(d, START_LOCK_FILE));
		const result = await takeSpoolStartLock(d);
		expect(result).toEqual({ status: "refused", reason: "symlink" });
		expect(existsSync(target)).toBe(false);
	});
});

describe("SB-1 the start marker read from /proc/<pid>/stat (Linux)", () => {
	test("SB-1 the start time is field 22, read after the last ')' so a command name with spaces and parentheses cannot shift it", () => {
		const fields = Array.from({ length: 50 }, (_, i) => String(i + 3));
		// field 3 is the state, so field 22 is index 19 after the name
		fields[0] = "S";
		fields[19] = "987654";
		const line = `4242 (we ird) (name) ${fields.join(" ")}`;
		expect(parseProcStatStartTime(line)).toBe("987654");
	});

	test("SB-1 an unparseable line gives no marker", () => {
		expect(parseProcStatStartTime("")).toBeUndefined();
		expect(parseProcStatStartTime("4242 (x) S 1 2")).toBeUndefined();
		expect(parseProcStatStartTime("no parens at all")).toBeUndefined();
	});
});
