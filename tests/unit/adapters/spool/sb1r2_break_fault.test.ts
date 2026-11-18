// Sweep SB-1, fix round 2, C2 (the round-1 check's SBC-2) and C5 (SBC-5).
//
// C2: one transient read error in a breaker let two takers hold `brain.lock`. The breaker that
// held level 1 (having passed over a crashed breaker's level-0 file) read `brain.lock` with an
// error (EIO), called that "changed", and removed the level-0 file it had passed over. A taker
// that had read level 0 before that removal then held level 1 again while a fresh taker held level
// 0: both verified the dead lock, both unlinked, both held. The rule now:
// - a breaker removes the files it passed over only when its outcome is `broken` (the dead lock is
//   gone, so they guard nothing); on `changed`, on any other outcome and on a throw it removes
//   only its own file;
// - a read of the lock that fails with anything other than "not there" is never "changed": it is
//   unreadable, and nothing is removed.
// The rewrite lock (`leads.lock`) shares the code: the same rule holds there.
//
// C5: a symbolic link placed at `brain.lock` between a taker's inspect and its break is never
// followed: the taker is refused (`symlink`), and neither the link nor its target is touched.
//
// The reviewer's G8 as the pin: gates on the real file system (vi.mock of node:fs/promises; every
// call passes through to the real one) and one injected EIO. Ordering is by gates, never by time.
import { randomUUID } from "node:crypto";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";

interface Gate {
	match: (op: string, path: string) => boolean;
	reached: () => void;
	wait: Promise<void>;
	used: boolean;
}

const g = vi.hoisted(() => ({
	gates: [] as Gate[],
	fault: undefined as ((op: string, path: string) => boolean) | undefined,
}));

vi.mock("node:fs/promises", async (original) => {
	const real = await original<typeof import("node:fs/promises")>();
	const wrap =
		<A extends unknown[], R>(op: string, fn: (...args: A) => Promise<R>) =>
		async (...args: A): Promise<R> => {
			const path = String(args[0]);
			const fault = g.fault;
			if (fault?.(op, path) === true) {
				g.fault = undefined;
				const error: NodeJS.ErrnoException = new Error("EIO (injected)");
				error.code = "EIO";
				throw error;
			}
			const gate = g.gates.find((x) => !x.used && x.match(op, path));
			if (gate !== undefined) {
				gate.used = true;
				gate.reached();
				await gate.wait;
			}
			return fn(...args);
		};
	return {
		...real,
		lstat: wrap("lstat", real.lstat as (...a: unknown[]) => Promise<unknown>),
		unlink: wrap("unlink", real.unlink as (...a: unknown[]) => Promise<void>),
		link: wrap("link", real.link as (...a: unknown[]) => Promise<void>),
		readFile: wrap(
			"readFile",
			real.readFile as (...a: unknown[]) => Promise<unknown>,
		),
	};
});

const { START_LOCK_FILE, takeSpoolStartLock } = await import(
	"../../../../src/adapters/spool/start_lock.js"
);
const { breakDead, ownFacts } = await import(
	"../../../../src/adapters/spool/lock_file.js"
);

function arm(match: (op: string, path: string) => boolean) {
	let open: () => void = () => {};
	let reached: () => void = () => {};
	const wait = new Promise<void>((resolve) => {
		open = resolve;
	});
	const reachedP = new Promise<void>((resolve) => {
		reached = resolve;
	});
	g.gates.push({ match, reached, wait, used: false });
	return { open, reached: reachedP };
}

function thisNamespace(): string | undefined {
	if (process.platform !== "linux") return undefined;
	try {
		return readlinkSync("/proc/self/ns/pid");
	} catch {
		return undefined;
	}
}

/** Holder facts of a process on this host that is gone. */
function dead(token: string = randomUUID()) {
	const ns = thisNamespace();
	return {
		pid: 999_999,
		host: hostname(),
		token,
		...(ns === undefined ? {} : { pid_namespace: ns }),
	};
}

let dir: string | undefined;
const opened: (() => void)[] = [];
afterEach(() => {
	for (const open of opened.splice(0)) open();
	g.gates.length = 0;
	g.fault = undefined;
	if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
	dir = undefined;
});

type Result = Awaited<ReturnType<typeof takeSpoolStartLock>>;
const tokenAt = (path: string): string =>
	JSON.parse(readFileSync(path, "utf8")).token;

/**
 * The reviewer's G8. `fault` names the one call of X's read of the lock that fails (EIO). Returns
 * X's outcome, the files after X, and the two takers' results.
 */
async function g8(fault: "lstat" | "readFile") {
	dir = mkdtempSync(join(tmpdir(), "sb1r2-g8-"));
	const path = join(dir, START_LOCK_FILE);
	const T = dead();
	const D = dead();
	writeFileSync(path, JSON.stringify(T), { mode: 0o600 });
	const L0 = `${path}.${T.token}.break`;
	const L1 = `${L0}.${D.token}`;
	writeFileSync(L0, JSON.stringify(D), { mode: 0o600 }); // a crashed breaker's file
	// W reads L0 (dead D), passes it over, and is paused just before it links L1.
	const gW = arm((op, p) => op === "link" && p.startsWith(`${L1}.`));
	opened.push(gW.open);
	const W = takeSpoolStartLock(dir);
	await gW.reached;
	// X passes L0, holds L1; its read of brain.lock fails once with EIO.
	g.fault = (op, p) => op === fault && p === path;
	const x = await breakDead(path, T, ownFacts(randomUUID()));
	const afterX = readdirSync(dir).sort();
	// Z, a fresh taker, is paused before it unlinks brain.lock (if it gets that far).
	const gZ = arm((op, p) => op === "unlink" && p === path);
	opened.push(gZ.open);
	const Z = takeSpoolStartLock(dir);
	const zDone = Z.then(() => undefined);
	await Promise.race([gZ.reached, zDone]);
	// W resumes; it is paused before its own unlink of brain.lock, if it ever gets there.
	const gW2 = arm((op, p) => op === "unlink" && p === path);
	opened.push(gW2.open);
	gW.open();
	await Promise.race([gW2.reached, W.then(() => undefined)]);
	gZ.open();
	const z = await Z;
	gW2.open();
	const w = await W;
	return { x, afterX, z, w, path, L0, L1 };
}

function holders(results: Result[]) {
	return results.flatMap((r) => (r.status === "held" ? [r] : []));
}

describe("SB-1 r2 C2 one read error under a breaker never lets two takers hold the lock", () => {
	for (const fault of ["lstat", "readFile"] as const) {
		test(`SB-1 r2 C2 the reviewer's G8 with one EIO on the lock's ${fault}: X is not "changed", keeps the file it passed over, and exactly one taker holds`, async () => {
			const r = await g8(fault);
			expect(r.x.kind, "an EIO read is never 'changed'").not.toBe("changed");
			expect(r.x.kind).not.toBe("broken");
			expect(
				r.afterX.includes(r.L0.slice(r.L0.lastIndexOf("/") + 1)),
				"the passed-over file is kept",
			).toBe(true);
			expect(existsSync(r.L1), "X removed its own file").toBe(false);
			const held = holders([r.z, r.w]);
			expect(
				[r.z.status, r.w.status],
				"exactly one of Z and W holds",
			).toContain("refused");
			expect(held).toHaveLength(1);
			expect(tokenAt(r.path), "the lock on disk is the holder's").toBe(
				held[0]?.lock.token,
			);
			for (const h of held) await h.lock.release();
		});
	}

	test("SB-1 r2 C2 a breaker whose outcome is 'changed' (the lock now carries another token) removes only its own file; the file it passed over stays", async () => {
		dir = mkdtempSync(join(tmpdir(), "sb1r2-changed-"));
		const path = join(dir, START_LOCK_FILE);
		const T = dead();
		const D = dead();
		const L0 = `${path}.${T.token}.break`;
		writeFileSync(path, JSON.stringify(dead()), { mode: 0o600 }); // no longer T's
		writeFileSync(L0, JSON.stringify(D), { mode: 0o600 });
		const x = await breakDead(path, T, ownFacts(randomUUID()));
		expect(x).toEqual({ kind: "changed" });
		expect(existsSync(L0), "the passed-over file stays").toBe(true);
		expect(existsSync(`${L0}.${D.token}`), "its own file is removed").toBe(
			false,
		);
	});

	test("SB-1 r2 C2 a breaker whose unlink of the lock throws (EIO) removes only its own file; the file it passed over stays", async () => {
		dir = mkdtempSync(join(tmpdir(), "sb1r2-throw-"));
		const path = join(dir, START_LOCK_FILE);
		const T = dead();
		const D = dead();
		const L0 = `${path}.${T.token}.break`;
		writeFileSync(path, JSON.stringify(T), { mode: 0o600 });
		writeFileSync(L0, JSON.stringify(D), { mode: 0o600 });
		g.fault = (op, p) => op === "unlink" && p === path;
		await expect(breakDead(path, T, ownFacts(randomUUID()))).rejects.toThrow(
			"EIO",
		);
		expect(existsSync(L0), "the passed-over file stays").toBe(true);
		expect(existsSync(`${L0}.${D.token}`), "its own file is removed").toBe(
			false,
		);
		expect(tokenAt(path), "the lock is untouched").toBe(T.token);
	});

	test("SB-1 r2 C2 'broken': the passed-over files and its own are removed (they guard nothing)", async () => {
		dir = mkdtempSync(join(tmpdir(), "sb1r2-broken-"));
		const path = join(dir, START_LOCK_FILE);
		const T = dead();
		const L0 = `${path}.${T.token}.break`;
		writeFileSync(path, JSON.stringify(T), { mode: 0o600 });
		writeFileSync(L0, JSON.stringify(dead()), { mode: 0o600 });
		expect(await breakDead(path, T, ownFacts(randomUUID()))).toEqual({
			kind: "broken",
		});
		expect(readdirSync(dir)).toEqual([]);
	});

	test("SB-1 r2 C2 the rewrite lock (leads.lock) shares the rule: one EIO on its read keeps the passed-over file and removes nothing else", async () => {
		dir = mkdtempSync(join(tmpdir(), "sb1r2-rewrite-"));
		const path = join(dir, "leads.lock");
		const T = dead();
		const D = dead();
		const L0 = `${path}.${T.token}.break`;
		writeFileSync(path, JSON.stringify(T), { mode: 0o600 });
		writeFileSync(L0, JSON.stringify(D), { mode: 0o600 });
		g.fault = (op, p) => op === "readFile" && p === path;
		const x = await breakDead(path, T, ownFacts(randomUUID()), () => undefined);
		expect(x.kind).not.toBe("changed");
		expect(x.kind).not.toBe("broken");
		expect(existsSync(L0)).toBe(true);
		expect(existsSync(`${L0}.${D.token}`)).toBe(false);
		expect(tokenAt(path)).toBe(T.token);
	});
});

describe("SB-1 r2 C5 a symbolic link at brain.lock during a break is never followed", () => {
	test("SB-1 r2 C5 a link (to a copy of the dead lock) put at brain.lock between the inspect and the break: refused as symlink; the link and its target untouched", async () => {
		dir = mkdtempSync(join(tmpdir(), "sb1r2-link-"));
		const path = join(dir, START_LOCK_FILE);
		const T = dead();
		const facts = JSON.stringify(T);
		writeFileSync(path, facts, { mode: 0o600 });
		const target = join(dir, "elsewhere.json");
		writeFileSync(target, facts, { mode: 0o600 });
		const L0 = `${path}.${T.token}.break`;
		// The taker has inspected the dead lock; it is paused before it links its breaker file.
		const gate = arm((op, p) => op === "link" && p.startsWith(`${L0}.`));
		opened.push(gate.open);
		const taking = takeSpoolStartLock(dir);
		await gate.reached;
		unlinkSync(path);
		symlinkSync(target, path);
		gate.open();
		const result = await taking;
		expect(result).toEqual({ status: "refused", reason: "symlink" });
		expect(readlinkSync(path), "the link is untouched").toBe(target);
		expect(readFileSync(target, "utf8"), "its target is untouched").toBe(facts);
		expect(existsSync(L0), "the breaker removed its own file").toBe(false);
	});
});
