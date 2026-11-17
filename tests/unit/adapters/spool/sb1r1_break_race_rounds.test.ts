// Sweep SB-1, fix round 1, B1 (review SBR-1), by chance: many rounds of several concurrent takers
// in one process, on a real file system, each round starting from a lock that names a dead pid of
// this host. Every round must end with exactly one holder, and with only `brain.lock` left in the
// directory once that holder has taken it.
//
// This can catch the old two-holders race only by chance (the reviewer saw it in about 1 round in
// 100 with six takers). On correct code it can never fail, whatever the interleaving or the
// machine's load; it asserts nothing about time.
import { randomUUID } from "node:crypto";
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import {
	START_LOCK_FILE,
	takeSpoolStartLock,
} from "../../../../src/adapters/spool/start_lock.js";

const TAKERS = 6;
const ROUNDS = 400;
// Hang guard only (never an assertion on time): the rounds run one after another.
const HANG_GUARD_MS = 900_000;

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

test(
	`SB-1 r1 B1 ${ROUNDS} rounds of ${TAKERS} concurrent takers on a dead holder's lock: every round exactly one holds`,
	async () => {
		dir = mkdtempSync(join(tmpdir(), "sb1r1-rounds-"));
		const lock = join(dir, START_LOCK_FILE);
		const ns = thisNamespace();
		const bad: string[] = [];
		for (let round = 0; round < ROUNDS; round++) {
			writeFileSync(
				lock,
				JSON.stringify({
					pid: 999_999,
					host: hostname(),
					token: randomUUID(),
					...(ns !== undefined ? { pid_namespace: ns } : {}),
				}),
				{ mode: 0o600 },
			);
			const results = await Promise.all(
				Array.from({ length: TAKERS }, () => takeSpoolStartLock(dir ?? "")),
			);
			const held = results.flatMap((r) => (r.status === "held" ? [r] : []));
			const onDisk = JSON.parse(readFileSync(lock, "utf8")).token;
			const left = readdirSync(dir);
			if (
				held.length !== 1 ||
				onDisk !== held[0]?.lock.token ||
				left.length !== 1
			)
				bad.push(
					`round ${round}: ${held.length} held; files ${JSON.stringify(left)}`,
				);
			for (const h of held) await h.lock.release();
			rmSync(lock, { force: true });
		}
		expect(bad).toEqual([]);
	},
	HANG_GUARD_MS,
);
