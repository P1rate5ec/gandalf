// Sweep SB-1, fix round 1, B1 (review SBR-1): exactly one brain ever holds `brain.lock`, also when
// several takers find a dead holder at once.
//
// The bug: a taker that judged the holder dead renamed the lock aside; if another taker had just
// replaced the dead lock with its own LIVE one, that live lock was moved, and a third taker
// created its own in the empty path: two holders. The ruled fix serialises the breakers: a taker
// that judges the holder dead first takes an exclusive breaker file (staged and link()ed like the
// lock itself), and only its holder re-reads `brain.lock`, checks it still carries the dead
// holder's token, and removes it. Nobody renames or removes a lock it has not verified.
//
// Breaker files are named for the dead lock they break: `brain.lock.<dead token>.break`. A breaker
// file whose own holder is provably dead (a crashed breaker) is passed over by one more level,
// named `<that breaker file>.<its holder's token>`, at most three levels in all; a stale breaker
// file of a lock that is gone blocks nothing.
//
// Ordering is by gates on the file system calls (vi.mock of node:fs/promises; every call passes
// through to the real one), never by time.
import { randomUUID } from "node:crypto";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";

/** Gates the test arms on the real file system calls. */
const gates = vi.hoisted(() => ({
	/** Holds the Nth read of `brain.lock` (counted while armed), before or after it, until `open()`. */
	read: undefined as
		| {
				nth: number;
				before: boolean;
				seen: number;
				reached: () => void;
				wait: Promise<void>;
		  }
		| undefined,
	/** Holds the first rename to a `.broken` name (the old breaker) until `open()`. */
	rename: undefined as { reached: () => void; wait: Promise<void> } | undefined,
}));

vi.mock("node:fs/promises", async (original) => {
	const real = await original<typeof import("node:fs/promises")>();
	return {
		...real,
		readFile: (async (...args: Parameters<typeof real.readFile>) => {
			const gate = gates.read;
			let held: Promise<void> | undefined;
			if (gate !== undefined && String(args[0]).endsWith("brain.lock")) {
				gate.seen++;
				if (gate.seen === gate.nth) {
					gates.read = undefined;
					held = gate.wait;
				}
			}
			if (held !== undefined && gate?.before === true) {
				gate.reached();
				await held;
			}
			const content = await real.readFile(...args);
			if (held !== undefined && gate?.before === false) {
				gate.reached();
				await held;
			}
			return content;
		}) as typeof real.readFile,
		rename: async (from: string, to: string) => {
			await real.rename(from, to);
			const gate = gates.rename;
			if (gate !== undefined && to.endsWith(".broken")) {
				gates.rename = undefined;
				gate.reached();
				await gate.wait;
			}
		},
	};
});

const { START_LOCK_FILE, takeSpoolStartLock } = await import(
	"../../../../src/adapters/spool/start_lock.js"
);
type Result = Awaited<ReturnType<typeof takeSpoolStartLock>>;

const GONE_PID = 999_999;
const DEAD_TOKEN = "55555555-5555-4555-8555-555555555555";

function thisNamespace(): string | undefined {
	if (process.platform !== "linux") return undefined;
	try {
		return readlinkSync("/proc/self/ns/pid");
	} catch {
		return undefined;
	}
}

/** Holder facts as another process on this host would have written them. */
function factsOf(fields: Record<string, unknown>): string {
	const ns = thisNamespace();
	return JSON.stringify({
		pid: GONE_PID,
		host: hostname(),
		token: randomUUID(),
		...(ns !== undefined ? { pid_namespace: ns } : {}),
		...fields,
	});
}

interface Gate {
	reached: Promise<void>;
	open: () => void;
}

function armRead(nth: number, when: "before" | "after"): Gate {
	let reached: () => void = () => {};
	let open: () => void = () => {};
	const reachedP = new Promise<void>((r) => {
		reached = r;
	});
	const wait = new Promise<void>((r) => {
		open = r;
	});
	gates.read = { nth, before: when === "before", seen: 0, reached, wait };
	return { reached: reachedP, open };
}

function armRename(): Gate {
	let reached: () => void = () => {};
	let open: () => void = () => {};
	const reachedP = new Promise<void>((r) => {
		reached = r;
	});
	const wait = new Promise<void>((r) => {
		open = r;
	});
	gates.rename = { reached, wait };
	return { reached: reachedP, open };
}

let dir: string | undefined;
afterEach(() => {
	gates.read = undefined;
	gates.rename = undefined;
	if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
	dir = undefined;
});

function freshDir(): string {
	dir = mkdtempSync(join(tmpdir(), "sb1r1-break-"));
	return dir;
}

const lockAt = (d: string) => join(d, START_LOCK_FILE);
const breakerAt = (d: string, deadToken: string) =>
	`${lockAt(d)}.${deadToken}.break`;
const tokenOnDisk = (d: string): string =>
	JSON.parse(readFileSync(lockAt(d), "utf8")).token;

function holders(results: Result[]) {
	return results.flatMap((r) => (r.status === "held" ? [r] : []));
}

async function releaseAll(results: Result[]) {
	for (const r of holders(results)) await r.lock.release();
}

describe("SB-1 r1 B1 a take-over race ends with exactly one holder", () => {
	test("SB-1 r1 B1 the reviewer's scenario: Q judged the dead lock dead, P takes it over, Q goes on while R starts: exactly one of P, Q, R holds, and the lock on disk is that one's", async () => {
		const d = freshDir();
		writeFileSync(lockAt(d), factsOf({ token: DEAD_TOKEN }), { mode: 0o600 });
		// Q reads the dead lock and is held right after the read (it has judged nothing yet).
		const qRead = armRead(1, "after");
		const q = takeSpoolStartLock(d);
		await qRead.reached;
		// P takes the dead holder's lock over completely.
		const p = await takeSpoolStartLock(d);
		expect(p.status).toBe("held");
		// Q goes on. The old breaker renamed P's live lock aside here: R would start in that window.
		const qRename = armRename();
		qRead.open();
		const qDone = q.then(() => undefined);
		await Promise.race([qRename.reached, qDone]);
		const r = await takeSpoolStartLock(d);
		qRename.open();
		const results = [p, await q, r];
		const held = holders(results);
		expect(
			results.map((x) => x.status),
			"exactly one holder",
		).toEqual(["held", "refused", "refused"]);
		expect(held).toHaveLength(1);
		expect(tokenOnDisk(d)).toBe(held[0]?.lock.token);
		await releaseAll(results);
		expect(readdirSync(d)).toEqual([]);
	});

	test("SB-1 r1 B1 a taker that finds another taker breaking the same dead lock (its breaker file held) is refused, naming that taker as another brain starting now (r2 C3), and removes nothing; the breaker then takes the lock", async () => {
		const d = freshDir();
		writeFileSync(lockAt(d), factsOf({ token: DEAD_TOKEN }), { mode: 0o600 });
		// X's second read of brain.lock is its check under the breaker file: X is held before it.
		const xCheck = armRead(2, "before");
		const x = takeSpoolStartLock(d);
		// (The old breaker never read the lock a second time: x then simply ends first.)
		await Promise.race([xCheck.reached, x.then(() => undefined)]);
		expect(existsSync(breakerAt(d, DEAD_TOKEN)), "X holds the breaker").toBe(
			true,
		);
		const y = await takeSpoolStartLock(d);
		expect(y).toEqual({
			status: "refused",
			reason: "starting",
			holder: { pid: process.pid, host: hostname() },
		});
		expect(tokenOnDisk(d), "Y removed nothing").toBe(DEAD_TOKEN);
		xCheck.open();
		const xr = await x;
		expect(xr.status).toBe("held");
		expect(xr.status === "held" ? xr.took_over : undefined).toEqual({
			pid: GONE_PID,
		});
		expect(readdirSync(d), "the breaker file is gone").toEqual([
			START_LOCK_FILE,
		]);
		await releaseAll([xr]);
	});

	test("SB-1 r1 B1 a breaker under its breaker file finds the lock no longer the dead holder's: it removes nothing and is refused as live", async () => {
		const d = freshDir();
		writeFileSync(lockAt(d), factsOf({ token: DEAD_TOKEN }), { mode: 0o600 });
		const xCheck = armRead(2, "before");
		const x = takeSpoolStartLock(d);
		// (The old breaker never read the lock a second time: x then simply ends first.)
		await Promise.race([xCheck.reached, x.then(() => undefined)]);
		// Meanwhile the dead lock was replaced by a live holder's (here by hand: pid 1 is alive).
		const live = factsOf({ pid: 1 });
		writeFileSync(lockAt(d), live, { mode: 0o600 });
		xCheck.open();
		expect(await x).toMatchObject({
			status: "refused",
			reason: "live",
			holder: { pid: 1 },
		});
		expect(readFileSync(lockAt(d), "utf8")).toBe(live);
		expect(readdirSync(d)).toEqual([START_LOCK_FILE]);
	});
});

describe("SB-1 r1 B1 a breaker file left by a crashed breaker", () => {
	test("SB-1 r1 B1 its holder provably dead: passed over by one level; the lock is taken over and both breaker files are removed", async () => {
		const d = freshDir();
		writeFileSync(lockAt(d), factsOf({ token: DEAD_TOKEN }), { mode: 0o600 });
		writeFileSync(breakerAt(d, DEAD_TOKEN), factsOf({}), { mode: 0o600 });
		const result = await takeSpoolStartLock(d);
		expect(result.status).toBe("held");
		expect(result.status === "held" ? result.took_over : undefined).toEqual({
			pid: GONE_PID,
		});
		expect(readdirSync(d)).toEqual([START_LOCK_FILE]);
		await releaseAll([result]);
	});

	test("SB-1 r1 B1 two crashed breakers in a row: passed over by two levels; taken over; every breaker file removed", async () => {
		const d = freshDir();
		writeFileSync(lockAt(d), factsOf({ token: DEAD_TOKEN }), { mode: 0o600 });
		const first = randomUUID();
		writeFileSync(breakerAt(d, DEAD_TOKEN), factsOf({ token: first }));
		writeFileSync(`${breakerAt(d, DEAD_TOKEN)}.${first}`, factsOf({}));
		const result = await takeSpoolStartLock(d);
		expect(result.status).toBe("held");
		expect(readdirSync(d)).toEqual([START_LOCK_FILE]);
		await releaseAll([result]);
	});

	test("SB-1 r1 B1 three crashed breakers in a row (the three levels used up): refused as breaker files blocking (r2 C3); nothing is removed", async () => {
		const d = freshDir();
		const lock = factsOf({ token: DEAD_TOKEN });
		writeFileSync(lockAt(d), lock, { mode: 0o600 });
		const first = randomUUID();
		const second = randomUUID();
		const level1 = breakerAt(d, DEAD_TOKEN);
		writeFileSync(level1, factsOf({ token: first }));
		writeFileSync(`${level1}.${first}`, factsOf({ token: second }));
		writeFileSync(`${level1}.${first}.${second}`, factsOf({}));
		const before = readdirSync(d).sort();
		const result = await takeSpoolStartLock(d);
		expect(result).toEqual({ status: "refused", reason: "breaker_files" });
		expect(readFileSync(lockAt(d), "utf8")).toBe(lock);
		expect(readdirSync(d).sort()).toEqual(before);
	});

	test("SB-1 r1 B1 its holder alive (pid 1): refused as another brain starting now, naming that holder (r2 C3); neither the lock nor the breaker file is touched", async () => {
		const d = freshDir();
		const lock = factsOf({ token: DEAD_TOKEN });
		const breaker = factsOf({ pid: 1 });
		writeFileSync(lockAt(d), lock, { mode: 0o600 });
		writeFileSync(breakerAt(d, DEAD_TOKEN), breaker, { mode: 0o600 });
		const result = await takeSpoolStartLock(d);
		expect(result).toEqual({
			status: "refused",
			reason: "starting",
			holder: { pid: 1, host: hostname() },
		});
		expect(readFileSync(lockAt(d), "utf8")).toBe(lock);
		expect(readFileSync(breakerAt(d, DEAD_TOKEN), "utf8")).toBe(breaker);
		expect(readdirSync(d).sort()).toEqual(
			[START_LOCK_FILE, `${START_LOCK_FILE}.${DEAD_TOKEN}.break`].sort(),
		);
	});

	test("SB-1 r1 B1 a breaker file that cannot be read: refused as breaker files blocking (r2 C3); nothing is touched", async () => {
		const d = freshDir();
		const lock = factsOf({ token: DEAD_TOKEN });
		writeFileSync(lockAt(d), lock, { mode: 0o600 });
		writeFileSync(breakerAt(d, DEAD_TOKEN), "{not json");
		const result = await takeSpoolStartLock(d);
		expect(result).toEqual({ status: "refused", reason: "breaker_files" });
		expect(readFileSync(lockAt(d), "utf8")).toBe(lock);
		expect(readFileSync(breakerAt(d, DEAD_TOKEN), "utf8")).toBe("{not json");
	});

	test("SB-1 r1 B1 a stale breaker file of a lock that is already gone blocks nothing: the lock is taken, and that file stays", async () => {
		const d = freshDir();
		writeFileSync(breakerAt(d, DEAD_TOKEN), factsOf({}));
		const result = await takeSpoolStartLock(d);
		expect(result.status).toBe("held");
		expect(result.status === "held" ? result.took_over : "x").toBeUndefined();
		expect(readdirSync(d).sort()).toEqual(
			[START_LOCK_FILE, `${START_LOCK_FILE}.${DEAD_TOKEN}.break`].sort(),
		);
		await releaseAll([result]);
	});
});
