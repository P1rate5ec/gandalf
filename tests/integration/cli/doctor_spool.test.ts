// `pnpm doctor`, check 4: the command against a temporary spool directory in each state (clean,
// a lock held, a lock left by an unclean stop, breaker files, records not yet imported). The
// lock is never taken and nothing is written by the command (doctor_safety.test.ts proves it).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
	loadDoctor,
	makeRepo,
	spoolRecord,
	writeBusiness,
	writeLock,
} from "./doctor_support.js";

let t: TestDatabase;
let repo: string;
let spoolDir: string;

beforeAll(loadDoctor);
beforeEach(async () => {
	t = await createTestDatabase();
	repo = makeRepo();
	writeBusiness(repo, FULL_BUSINESS);
	spoolDir = join(mkdtempSync(join(tmpdir(), "nick-doctor-spool-")), "spool");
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
	const spoolLines = async (over = {}) => {
		const { run, report } = await make({ driver: "pglite", ...over }).json();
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
		if (taken.status === "held") await taken.lock.release();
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

	test("a path that is a file: fail", async () => {
		const file = join(spoolDir, "a-file");
		writeFileSync(file, "");
		const env = { ...completeEnv(spoolDir), SPOOL_DIR: file };
		expect((await spoolLines({ env })).lines["spool.directory"]).toBe(
			"fail spool_path_not_a_directory",
		);
	});
});
