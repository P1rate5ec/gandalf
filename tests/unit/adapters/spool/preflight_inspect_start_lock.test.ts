// Review DR2-4: `inspectStartLock` says, by reading only, what `takeSpoolStartLock` would
// answer. One table of spool-directory states drives BOTH functions: the inspection runs on the
// fixture (which must be left byte for byte as it was), then the real take runs on the same
// fixture, and the two must agree: free with held, takeover with held-after-takeover, and a
// refusal with the same reason. `pnpm preflight` prints its lock and breaker lines from this.
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { pidNamespace } from "../../../../src/adapters/spool/lock_file.js";
import {
	inspectStartLock,
	START_LOCK_FILE,
	type StartLockInspection,
	takeSpoolStartLock,
} from "../../../../src/adapters/spool/start_lock.js";

const made: string[] = [];
afterEach(() => {
	for (const dir of made.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const child = spawnSync(process.execPath, ["-e", ""]);
if (!child.pid || child.status !== 0) throw new Error("no exited pid");
const DEAD = child.pid;

const facts = (pid: number, token: string, host = hostname()) => {
	const namespace = pidNamespace();
	return JSON.stringify({
		pid,
		host,
		token,
		...(namespace === undefined ? {} : { pid_namespace: namespace }),
	});
};

const T = () => randomUUID();
const lockAt = (dir: string) => join(dir, START_LOCK_FILE);

/** [name, how the directory is made, what the inspection must say, breaker files counted] */
const STATES: [
	string,
	(dir: string) => void,
	StartLockInspection["start"] | string,
	number,
][] = [
	["an empty directory", () => undefined, "free", 0],
	[
		"a directory that does not exist",
		(dir) => rmSync(dir, { recursive: true }),
		"free",
		0,
	],
	[
		"a lock whose holder is gone",
		(dir) => writeFileSync(lockAt(dir), facts(DEAD, T())),
		"takeover",
		0,
	],
	[
		"a dead lock and one breaker whose holder is gone too",
		(dir) => {
			const token = T();
			writeFileSync(lockAt(dir), facts(DEAD, token));
			writeFileSync(`${lockAt(dir)}.${token}.break`, facts(DEAD, T()));
		},
		"takeover",
		1,
	],
	[
		"a dead lock and a breaker held by a live process",
		(dir) => {
			const token = T();
			writeFileSync(lockAt(dir), facts(DEAD, token));
			writeFileSync(`${lockAt(dir)}.${token}.break`, facts(process.pid, T()));
		},
		"starting",
		1,
	],
	[
		"a dead lock and a breaker that cannot be read",
		(dir) => {
			const token = T();
			writeFileSync(lockAt(dir), facts(DEAD, token));
			writeFileSync(`${lockAt(dir)}.${token}.break`, "torn");
		},
		"breaker_files",
		1,
	],
	[
		"a dead lock and a breaker that is a symbolic link",
		(dir) => {
			const token = T();
			writeFileSync(lockAt(dir), facts(DEAD, token));
			symlinkSync(join(dir, "nowhere"), `${lockAt(dir)}.${token}.break`);
		},
		"breaker_files",
		1,
	],
	[
		"a dead lock and three crashed breakers in a row",
		(dir) => {
			const token = T();
			writeFileSync(lockAt(dir), facts(DEAD, token));
			let name = `${lockAt(dir)}.${token}.break`;
			for (let level = 0; level < 3; level++) {
				const next = T();
				writeFileSync(name, facts(DEAD, next));
				name = `${name}.${next}`;
			}
		},
		"breaker_files",
		3,
	],
	[
		"a dangling symbolic link at the lock path",
		(dir) => symlinkSync(join(dir, "nowhere"), lockAt(dir)),
		"symlink",
		0,
	],
	[
		"a directory at the lock path",
		(dir) => mkdirSync(lockAt(dir)),
		"unreadable",
		0,
	],
	[
		"an empty file at the lock path",
		(dir) => writeFileSync(lockAt(dir), ""),
		"unreadable",
		0,
	],
	[
		"a lock held by a live process on this host",
		(dir) => writeFileSync(lockAt(dir), facts(process.pid, T())),
		"live",
		0,
	],
	[
		"a lock held from another host",
		(dir) => writeFileSync(lockAt(dir), facts(1, T(), "another-host.invalid")),
		"unprovable",
		0,
	],
	[
		"breaker files of a lock that is gone",
		(dir) => {
			writeFileSync(`${lockAt(dir)}.${T()}.break`, facts(DEAD, T()));
			writeFileSync(`${lockAt(dir)}.${T()}.new`, "{}");
		},
		"free",
		1,
	],
];

/** Every entry: type, mode, size, modification time, digest. */
function listing(dir: string): string[] {
	if (!existsSync(dir)) return ["(missing)"];
	return readdirSync(dir)
		.sort()
		.map((name) => {
			const info = lstatSync(join(dir, name));
			const digest = info.isFile()
				? createHash("sha256")
						.update(readFileSync(join(dir, name)))
						.digest("hex")
				: "-";
			return `${name} ${info.mode} ${info.size} ${info.mtimeMs} ${digest}`;
		});
}

describe("inspectStartLock agrees with takeSpoolStartLock", () => {
	test.each(STATES)("%s", async (_name, arrange, expected, breakers) => {
		const dir = join(
			mkdtempSync(join(tmpdir(), "nick-inspect-lock-")),
			"spool",
		);
		made.push(join(dir, ".."));
		mkdirSync(dir);
		arrange(dir);
		const before = listing(dir);

		const seen = await inspectStartLock(dir);
		expect(seen.start === "refused" ? seen.reason : seen.start).toBe(expected);
		expect(seen.breaker_files).toBe(breakers);
		// Read only: nothing created, taken, broken or removed, a missing directory still missing.
		expect(listing(dir)).toEqual(before);

		const taken = await takeSpoolStartLock(dir);
		if (seen.start === "refused") {
			expect(taken.status).toBe("refused");
			if (taken.status === "refused") expect(taken.reason).toBe(seen.reason);
		} else {
			expect(taken.status).toBe("held");
			if (taken.status === "held") {
				expect(taken.took_over !== undefined).toBe(seen.start === "takeover");
				await taken.lock.release();
			}
		}
	});
});
