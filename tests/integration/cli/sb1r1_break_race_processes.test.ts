// Sweep SB-1, fix round 1, B1 (review SBR-1), with real processes: several child processes take
// the start-up lock of one directory at the same moment, the directory starting each round with a
// lock that names a dead pid of this host. Every round exactly one holds.
//
// The children (sb1r1_take_child.ts) are started once and reused for every round; each is held by
// its ChildProcess handle and stops on its own when its stdin ends (or, after a failure, by a
// signal to that child's own pid only). Ordering is by lines the children print; the timeout is a
// hang guard only. Like the in-process rounds, this catches the old race only by chance (the
// reviewer saw it in 4 of 25 rounds of six processes) and can never fail on correct code.
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import {
	START_LOCK_FILE,
	takeSpoolStartLock,
} from "../../../src/adapters/spool/start_lock.js";
import { REPO_ROOT } from "./run_cli.js";

const TSX_IMPORT = import.meta.resolve("tsx");
const CHILD = new URL("./sb1r1_take_child.ts", import.meta.url).pathname;
const CHILDREN = 6;
const ROUNDS = 12;
// Hang guard only (no assertion on time): six children load tsx on a loaded machine.
const HANG_GUARD_MS = 900_000;

interface Taker {
	child: ChildProcess;
	out: string;
	exited: Promise<void>;
	/** Resolves once the child's output holds `count` lines starting with `prefix`. */
	lines(prefix: string, count: number): Promise<string[]>;
}

const takers: Taker[] = [];
let dir: string | undefined;

afterEach(async () => {
	for (const t of takers.splice(0)) {
		if (t.child.exitCode === null && t.child.signalCode === null) {
			t.child.kill("SIGKILL"); // this child's own pid only
			await t.exited;
		}
	}
	if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
	dir = undefined;
});

function startTaker(): Taker {
	const child = spawn(process.execPath, ["--import", TSX_IMPORT, CHILD], {
		cwd: REPO_ROOT,
		env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
		stdio: ["pipe", "pipe", "inherit"],
	});
	const waiters: (() => void)[] = [];
	const taker: Taker = {
		child,
		out: "",
		exited: new Promise((resolve) => {
			child.once("exit", () => resolve());
		}),
		lines(prefix, count) {
			const found = () =>
				taker.out.split("\n").filter((l) => l.startsWith(prefix));
			return new Promise((resolve, reject) => {
				const check = () => {
					if (found().length >= count) resolve(found());
					else if (child.exitCode !== null || child.signalCode !== null)
						reject(new Error(`child exited: ${taker.out}`));
					else waiters.push(check);
				};
				check();
			});
		},
	};
	child.stdout?.on("data", (d) => {
		taker.out += String(d);
		for (const wake of waiters.splice(0)) wake();
	});
	child.once("exit", () => {
		for (const wake of waiters.splice(0)) wake();
	});
	takers.push(taker);
	return taker;
}

test(
	`SB-1 r1 B1 ${ROUNDS} rounds of ${CHILDREN} processes taking a dead holder's lock at once: every round exactly one holds`,
	async () => {
		dir = mkdtempSync(join(tmpdir(), "sb1r1-procs-"));
		const lock = join(dir, START_LOCK_FILE);
		// Some hosts cannot prove a pid is dead (the lock answers "unprovable").
		// The race is not runnable there. A host that can prove it still runs below.
		writeFileSync(
			lock,
			JSON.stringify({ pid: 999_999, host: hostname(), token: randomUUID() }),
			{ mode: 0o600 },
		);
		const probe = await takeSpoolStartLock(dir);
		if (probe.status === "refused" && probe.reason === "unprovable") return;
		if (probe.status === "held") await probe.lock.release();
		rmSync(lock, { force: true });
		const all = Array.from({ length: CHILDREN }, () => startTaker());
		await Promise.all(all.map((t) => t.lines("ready", 1)));
		const bad: string[] = [];
		for (let round = 1; round <= ROUNDS; round++) {
			writeFileSync(
				lock,
				JSON.stringify({ pid: 999_999, host: hostname(), token: randomUUID() }),
				{ mode: 0o600 },
			);
			for (const t of all) t.child.stdin?.write(`go ${dir}\n`);
			const results = await Promise.all(
				all.map(async (t) => {
					const lines = await t.lines("result ", round);
					return JSON.parse(lines[round - 1]?.slice(7) ?? "{}") as {
						status: string;
						token?: string;
					};
				}),
			);
			const held = results.filter((r) => r.status === "held");
			const onDisk = JSON.parse(readFileSync(lock, "utf8")).token;
			if (held.length !== 1 || held[0]?.token !== onDisk)
				bad.push(`round ${round}: ${held.length} held`);
			for (const t of all) t.child.stdin?.write("release\n");
			await Promise.all(all.map((t) => t.lines("released", round)));
			const left = readdirSync(dir);
			if (left.length !== 0)
				bad.push(`round ${round}: left ${JSON.stringify(left)}`);
			rmSync(lock, { force: true });
		}
		for (const t of all) t.child.stdin?.end();
		await Promise.all(all.map((t) => t.exited));
		expect(bad).toEqual([]);
	},
	HANG_GUARD_MS,
);
