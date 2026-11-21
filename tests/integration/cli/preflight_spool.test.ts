// `pnpm preflight`, check 4: the command against a temporary spool directory in each state (clean,
// a lock held, a lock left by an unclean stop, breaker files, records not yet imported). The
// lock is never taken and nothing is written by the command (preflight_safety.test.ts proves it).
import { randomUUID } from "node:crypto";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import { createTestDatabase, type TestDatabase } from "../../support/db.js";
import {
	completeEnv,
	exitedPid,
	FULL_BUSINESS,
	harness,
	loadPreflight,
	makeRepo,
	spoolRecord,
	writeBusiness,
	writeLock,
} from "./preflight_support.js";

let t: TestDatabase;
let repo: string;
let spoolDir: string;

beforeAll(loadPreflight);
beforeEach(async () => {
	t = await createTestDatabase();
	repo = makeRepo();
	writeBusiness(repo, FULL_BUSINESS);
	spoolDir = join(
		mkdtempSync(join(tmpdir(), "nick-preflight-spool-")),
		"spool",
	);
	mkdirSync(spoolDir, { mode: 0o700 });
});
afterEach(async () => {
	await t.close();
	rmSync(repo, { recursive: true, force: true });
	rmSync(join(spoolDir, ".."), { recursive: true, force: true });
});

const make = (
	over: Parameters<typeof harness>[0] extends infer O ? Partial<O> : never = {},
) => harness({ db: t.db, spoolDir, repoRoot: repo, ...over });

describe("the spool directory", () => {
	const spoolLines = async (over = {}, argv: string[] = []) => {
		const { run, report } = await make({ driver: "pglite", ...over }).json(
			argv,
		);
		return {
			run,
			lines: Object.fromEntries(
				report.checks
					.filter((check) => check.id.startsWith("spool."))
					.map((check) => [check.id, `${check.status} ${check.code}`]),
			),
			report,
		};
	};

	test("clean", async () => {
		expect((await spoolLines()).lines).toEqual({
			"spool.directory": "pass spool_directory_usable",
			"spool.lock": "pass no_brain_lock",
			"spool.breakers": "pass no_breaker_files",
			"spool.pending": "pass nothing_to_import",
		});
	});

	test("a lock held by a live process: a warning, and the run is still ok", async () => {
		const taken = await new FileLeadSpool(spoolDir).takeStartLock();
		expect(taken.status).toBe("held");
		const { run, lines } = await spoolLines();
		expect(lines["spool.lock"]).toBe("warn lock_held_by_live_process");
		expect(run.code).toBe(0);
		// DR2-20: beside a running brain `--for live` still only warns, and names the pid.
		const live = await spoolLines({}, ["--for", "live"]);
		expect(live.lines["spool.lock"]).toBe("warn lock_held_by_live_process");
		expect(
			live.report.checks.find((check) => check.id === "spool.lock")?.details,
		).toEqual({ pid: process.pid });
		// About to start one: a live holder is a failure.
		const stopped = await spoolLines({}, ["--expect-brain", "stopped"]);
		expect(stopped.lines["spool.lock"]).toBe("fail lock_held_by_live_process");
		expect(stopped.run.code).toBe(1);
		// Checking a running system: it is what was expected.
		const running = await spoolLines({}, [
			"--for",
			"live",
			"--expect-brain",
			"running",
		]);
		expect(running.lines["spool.lock"]).toBe("pass lock_held_by_live_process");
		expect((await spoolLines({}, ["--expect-brain", "running"])).run.code).toBe(
			0,
		);
		if (taken.status === "held") await taken.lock.release();
	});

	test("--expect-brain running with no brain there: fail", async () => {
		const { run, lines } = await spoolLines({}, ["--expect-brain", "running"]);
		expect(lines["spool.lock"]).toBe("fail no_brain_running");
		expect(run.code).toBe(1);
		writeLock(spoolDir, exitedPid());
		expect(
			(await spoolLines({}, ["--expect-brain", "running"])).lines["spool.lock"],
		).toBe("fail no_brain_running");
		expect(
			(await spoolLines({}, ["--expect-brain", "stopped"])).lines["spool.lock"],
		).toBe("warn lock_left_by_unclean_stop");
	});

	/** A dead holder's lock with `levels` crashed breakers in a row beside it. */
	const deadLockWithBreakers = (levels: number) => {
		writeLock(spoolDir, exitedPid());
		const lock = join(spoolDir, "brain.lock");
		const dead = JSON.parse(readFileSync(lock, "utf8"));
		let name = `${lock}.${dead.token}.break`;
		for (let level = 0; level < levels; level++) {
			const token = randomUUID();
			writeFileSync(name, JSON.stringify({ ...dead, host: hostname(), token }));
			name = `${name}.${token}`;
		}
	};

	test("a dead lock and one crashed breaker: the takeover still goes through, both lines warn", async () => {
		deadLockWithBreakers(1);
		const { run, lines } = await spoolLines();
		expect(lines["spool.lock"]).toBe("warn lock_left_by_unclean_stop");
		expect(lines["spool.breakers"]).toBe("warn breaker_files_present");
		expect(run.code).toBe(0);
	});

	test("a dead lock and three crashed breakers: a start is refused, both lines fail (DR2-4)", async () => {
		deadLockWithBreakers(3);
		const { run, lines } = await spoolLines();
		expect(lines["spool.lock"]).toBe(
			"fail lock_takeover_blocked_by_breaker_files",
		);
		expect(lines["spool.breakers"]).toBe("fail breaker_files_block_start");
		expect(run.code).toBe(1);
	});

	test("a dead lock and a breaker that cannot be read: refused the same way", async () => {
		writeLock(spoolDir, exitedPid());
		const lock = join(spoolDir, "brain.lock");
		const { token } = JSON.parse(readFileSync(lock, "utf8"));
		writeFileSync(`${lock}.${token}.break`, "torn");
		expect((await spoolLines()).lines["spool.lock"]).toBe(
			"fail lock_takeover_blocked_by_breaker_files",
		);
	});

	test("a lock left by an unclean stop: a warning", async () => {
		writeLock(spoolDir, exitedPid());
		expect((await spoolLines()).lines["spool.lock"]).toBe(
			"warn lock_left_by_unclean_stop",
		);
	});

	test("a lock from another host: unknown", async () => {
		writeFileSync(
			join(spoolDir, "brain.lock"),
			JSON.stringify({
				pid: 1,
				host: "another-host.invalid",
				token: "0b0e7a52-5d0c-4f0e-9b1a-3f6f8c2d1e4a",
			}),
		);
		expect((await spoolLines()).lines["spool.lock"]).toBe(
			"unknown lock_holder_unprovable",
		);
	});

	test("a lock that cannot be read: fail", async () => {
		writeFileSync(join(spoolDir, "brain.lock"), "not a lock");
		const { run, lines } = await spoolLines();
		expect(lines["spool.lock"]).toBe("fail lock_unreadable");
		expect(run.code).toBe(1);
	});

	test("a lock that is a directory: fail", async () => {
		mkdirSync(join(spoolDir, "brain.lock"));
		expect((await spoolLines()).lines["spool.lock"]).toBe(
			"fail lock_unreadable",
		);
	});

	test("breaker files are counted", async () => {
		writeFileSync(join(spoolDir, "brain.lock.aaaa.break"), "{}");
		writeFileSync(join(spoolDir, "brain.lock.aaaa.break.bbbb"), "{}");
		writeFileSync(join(spoolDir, "brain.lock.cccc.new"), "{}");
		const { lines, report } = await spoolLines();
		expect(lines["spool.breakers"]).toBe("warn breaker_files_present");
		expect(
			report.checks.find((check) => check.id === "spool.breakers")?.details,
		).toEqual({ files: 2 });
	});

	test("records not yet imported are counted", async () => {
		const spool = new FileLeadSpool(spoolDir);
		await spool.append(spoolRecord());
		await spool.append(spoolRecord());
		const { run, lines, report } = await spoolLines();
		expect(lines["spool.pending"]).toBe("warn records_not_imported");
		expect(
			report.checks.find((check) => check.id === "spool.pending")?.details,
		).toEqual({ records: 2, corrupt_lines: 0 });
		expect(run.code).toBe(0);
	});

	test("an imported record is no longer counted, and a corrupt line is", async () => {
		const spool = new FileLeadSpool(spoolDir);
		const record = spoolRecord();
		await spool.append(record);
		await spool.readPending();
		await spool.markReplayed([record.spool_id]);
		expect((await spoolLines()).lines["spool.pending"]).toBe(
			"pass nothing_to_import",
		);
		writeFileSync(join(spoolDir, "leads.jsonl"), "{torn", { flag: "a" });
		const { lines, report } = await spoolLines();
		expect(lines["spool.pending"]).toBe("warn corrupt_spool_lines");
		expect(
			report.checks.find((check) => check.id === "spool.pending")?.details,
		).toEqual({ records: 0, corrupt_lines: 1 });
	});

	test("a damaged sidecar fails the pending line only", async () => {
		writeFileSync(join(spoolDir, "applied.json"), "{broken");
		const { lines } = await spoolLines();
		expect(lines["spool.pending"]).toBe("fail check_threw");
		expect(lines["spool.directory"]).toBe("pass spool_directory_usable");
	});

	test("a directory that does not exist yet: a warning, and the other lines read as empty", async () => {
		const missing = join(spoolDir, "not-there");
		const env = { ...completeEnv(spoolDir), SPOOL_DIR: missing };
		expect((await spoolLines({ env })).lines).toEqual({
			"spool.directory": "warn spool_directory_missing",
			"spool.lock": "pass no_brain_lock",
			"spool.breakers": "pass no_breaker_files",
			"spool.pending": "pass nothing_to_import",
		});
	});

	const isRoot = process.getuid?.() === 0;

	test.skipIf(isRoot)(
		"a directory this user may not write to (mode 0500): fail, by its permission bits",
		async () => {
			chmodSync(spoolDir, 0o500);
			try {
				const { run, lines } = await spoolLines();
				expect(lines["spool.directory"]).toBe(
					"fail spool_directory_not_writable",
				);
				expect(run.code).toBe(1);
			} finally {
				chmodSync(spoolDir, 0o700);
			}
		},
	);

	test.skipIf(isRoot)(
		"a missing directory the brain could not create (its parent is mode 0500): fail",
		async () => {
			const env = {
				...completeEnv(spoolDir),
				SPOOL_DIR: join(spoolDir, "a", "b"),
			};
			chmodSync(spoolDir, 0o500);
			try {
				expect((await spoolLines({ env })).lines["spool.directory"]).toBe(
					"fail spool_directory_not_creatable",
				);
			} finally {
				chmodSync(spoolDir, 0o700);
			}
		},
	);

	test("a missing directory under a path that is a file: not creatable", async () => {
		const file = join(spoolDir, "a-file");
		writeFileSync(file, "");
		const env = { ...completeEnv(spoolDir), SPOOL_DIR: join(file, "sub") };
		expect((await spoolLines({ env })).lines["spool.directory"]).toBe(
			"fail spool_directory_not_creatable",
		);
	});

	test("a path that is a file: fail", async () => {
		const file = join(spoolDir, "a-file");
		writeFileSync(file, "");
		const env = { ...completeEnv(spoolDir), SPOOL_DIR: file };
		expect((await spoolLines({ env })).lines["spool.directory"]).toBe(
			"fail spool_path_not_a_directory",
		);
	});
});
