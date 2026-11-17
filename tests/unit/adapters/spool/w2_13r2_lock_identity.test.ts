// OP-16 (review OR-6): the rewrite lock is broken only for a holder that is PROVABLY dead: the
// same host, the same pid-namespace identity (where the system provides one) and a process that
// is gone. A holder with another host name, another or unknown namespace identity, or contents
// that cannot be read is never broken. Driven through the lock file's contents.
//
// What the code can know: on Linux a process's pid namespace is named by the link
// /proc/self/ns/pid ("pid:[<inode>]"), so a lock records it and a reader compares it. macOS has
// no pid namespaces and provides no such identity, so a macOS lock records none; a lock that
// names one came from another system (a Linux container or VM sharing the directory) and is
// never broken here. The lock field is `pid_namespace` (a string; absent where the system
// provides none). Separate namespaces cannot be created on this machine: the Linux-only cases
// run only on Linux.
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	readlinkSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../../../src/adapters/spool/port.js";

const TOKEN = "22222222-2222-4222-8222-222222222222";
/** A pid no process can have (above the largest pid either system hands out). */
const GONE_PID = 999_999;
/** An identity no process on this machine has (the namespace of another system). */
const FOREIGN_NAMESPACE = "pid:[4026539999]";

/** This system's pid-namespace identity, or undefined where it provides none. */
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

const record: SpoolRecord = {
	spool_id: "00000000-0000-4000-8000-0000000000b6",
	recorded_at: "2030-01-07T15:00:00.000Z",
	call: {
		provider: "testvoice",
		provider_call_id: "pc-lock-identity",
		from_e164: null,
		to_e164: null,
	},
	captured: {},
	turns: [{ role: "caller", text: "applied words" }],
	reason: "database_unavailable",
};

/** A spool whose one line is applied (removable), and `lock` as the rewrite lock on disk. */
async function appliedSpoolUnder(lock: string): Promise<FileLeadSpool> {
	dir = mkdtempSync(join(tmpdir(), "w2-13r2-op16-"));
	const spool = new FileLeadSpool(dir);
	await spool.append(record);
	await spool.readPending();
	await spool.markReplayed([record.spool_id]);
	writeFileSync(join(dir, "leads.lock"), lock, { mode: 0o600 });
	return spool;
}

async function expectNeverBroken(lock: string): Promise<void> {
	const spool = await appliedSpoolUnder(lock);
	const result = await spool.compact();
	expect(result).toEqual({ removed: 0, skipped: true });
	const lockPath = join(dir ?? "", "leads.lock");
	expect(existsSync(lockPath), "the lock is still on disk").toBe(true);
	expect(readFileSync(lockPath, "utf8")).toBe(lock);
	expect(readFileSync(join(dir ?? "", "leads.jsonl"), "utf8")).toContain(
		"applied words",
	);
}

const lockOf = (fields: Record<string, unknown>) =>
	JSON.stringify({ pid: GONE_PID, host: hostname(), token: TOKEN, ...fields });

describe("OP-16 (OR-6): a lock is broken only for a provably dead holder", () => {
	test("OP-16a same host, a pid that is gone, but ANOTHER pid-namespace identity: never broken", async () => {
		await expectNeverBroken(lockOf({ pid_namespace: FOREIGN_NAMESPACE }));
	});

	test("OP-16b same host, a pid that is gone, a namespace identity that cannot be read (not a string): never broken", async () => {
		await expectNeverBroken(lockOf({ pid_namespace: 4026531836 }));
	});

	test.runIf(process.platform === "linux")(
		"OP-16c (Linux only) same host, a pid that is gone, NO namespace identity where the system provides one (unknown): never broken",
		async () => {
			await expectNeverBroken(lockOf({}));
		},
	);

	test("OP-16d regression pin: another host name is never broken, even with this system's identity", async () => {
		const ns = thisNamespace();
		await expectNeverBroken(
			lockOf({
				host: "replay-container-7f3a",
				...(ns !== undefined ? { pid_namespace: ns } : {}),
			}),
		);
	});

	test("OP-16e regression pin: an unreadable lock is never broken", async () => {
		await expectNeverBroken("{not json");
	});

	test("OP-16f regression pin: a pid that exists (pid 1, alive on every system) is never broken", async () => {
		const ns = thisNamespace();
		await expectNeverBroken(
			lockOf({ pid: 1, ...(ns !== undefined ? { pid_namespace: ns } : {}) }),
		);
	});

	test("OP-16g regression pin (liveness): same host, this system's identity, a pid that is gone: broken, and the rewrite runs", async () => {
		const ns = thisNamespace();
		const spool = await appliedSpoolUnder(
			lockOf(ns !== undefined ? { pid_namespace: ns } : {}),
		);
		expect(await spool.compact()).toEqual({ removed: 1, skipped: false });
		expect(readFileSync(join(dir ?? "", "leads.jsonl"), "utf8")).toBe("");
	});
});
