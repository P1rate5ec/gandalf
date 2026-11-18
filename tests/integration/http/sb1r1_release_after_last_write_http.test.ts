// Sweep SB-1, fix round 1, B2 (review SBR-2): the brain's spool start-up lock is released only
// after this process's last spool write has landed, or not at all.
//
// The reviewer's scenario: the database is down, a call's words go to the spool, and the spool's
// write is held in flight (a gate on the spool file's open: vi.mock of node:fs/promises, every
// other call the real one). Closing the app ends the call; its last capture try loses the bound
// of the injected timer (`io_timer`, fired by the test), so the write is still pending when the
// owner alerts close. Before this fix the lock was released right then, and the write landed
// later: a second brain started in that window shares the directory with a landing write.
//
// - When the write lands before the release's own bound (the same injected timer, never fired
//   here until the write has landed), the lock is released after it, and no write follows.
// - When the bound passes first, close still returns, the lock stays on disk (the next start on
//   this host takes it over once this process is gone), and one log line with no caller data
//   says so.
// No wall-clock time: ordering is by the gate, conditions and the injected timer.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Logger } from "pino";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ScriptedLlmClient } from "../../../src/adapters/llm/scripted.js";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import {
	type SpoolStartLock,
	START_LOCK_FILE,
} from "../../../src/adapters/spool/start_lock.js";
import type { BrainApp } from "../../../src/http/brain/app.js";
import { CaptureWork } from "../../../src/http/brain/capture_work.js";
import { releaseAfterLastWrite } from "../../../src/http/brain/spool_lock_release.js";
import { createFailingTestDatabase } from "../../support/failing_db.js";
import { until } from "../../support/until.js";
import {
	GatedTimer,
	settleFiring,
} from "../../unit/receptionist/w2_15r2_support.js";
import { createTestDeps } from "../services/support.js";
import {
	AUTH,
	type BrainFixture,
	createBrainFixture,
	startCall,
} from "./brain_support.js";

const gate = vi.hoisted(() => ({
	armed: false,
	wait: Promise.resolve(),
	open: () => {},
}));

vi.mock("node:fs/promises", async (original) => {
	const real = await original<typeof import("node:fs/promises")>();
	return {
		...real,
		open: (async (...args: Parameters<typeof real.open>) => {
			if (gate.armed && String(args[0]).endsWith("leads.jsonl"))
				await gate.wait;
			return real.open(...args);
		}) as typeof real.open,
	};
});

function holdSpoolWrites(): void {
	gate.wait = new Promise<void>((resolve) => {
		gate.open = () => {
			gate.armed = false;
			resolve();
		};
	});
	gate.armed = true;
}

/** The real file spool, counting its appends and saying when the release asks it for idle. */
class WatchedSpool extends FileLeadSpool {
	started = 0;
	landed = 0;
	idleAsked = false;
	override append(record: SpoolRecord): Promise<void> {
		this.started++;
		const write = super.append(record);
		write.then(
			() => {
				this.landed++;
			},
			() => undefined,
		);
		return write;
	}
	override idle(): Promise<void> {
		this.idleAsked = true;
		return super.idle();
	}
}

const logged: { level: string; fields: Record<string, unknown> }[] = [];
function fakeLogger(): Logger {
	const at =
		(level: string) =>
		(fields: unknown): void => {
			if (fields !== null && typeof fields === "object")
				logged.push({ level, fields: fields as Record<string, unknown> });
		};
	const logger: Record<string, unknown> = {};
	for (const level of ["trace", "debug", "info", "warn", "error", "fatal"])
		logger[level] = at(level);
	logger.child = () => logger;
	return logger as unknown as Logger;
}

const NAME = "Zorbo Testcaller";
let cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
	gate.open();
	for (const step of cleanup.reverse()) await step();
	cleanup = [];
	logged.length = 0;
});

interface Scene {
	app: BrainApp;
	spool: WatchedSpool;
	timer: GatedTimer;
	lock: SpoolStartLock;
	fx: BrainFixture;
	/** What the lock's release saw: the appends started and landed at that moment. */
	released: { started: number; landed: number }[];
}

/** A brain on a database that is down, holding its spool's start-up lock; one call spooling. */
async function scene(): Promise<Scene> {
	const failing = await createFailingTestDatabase();
	cleanup.push(() => failing.close());
	const base = await createTestDeps();
	cleanup.push(() => base.close());
	const fx = await createBrainFixture({
		llm: new ScriptedLlmClient([]),
		services: { ...base, db: failing.db },
	});
	cleanup.push(() => fx.close());
	const timer = new GatedTimer();
	cleanup.push(async () => timer.fireAll());
	const spool = new WatchedSpool(fx.spoolDir);
	const taken = await spool.takeStartLock();
	if (taken.status !== "held") throw new Error("the lock was not taken");
	const released: Scene["released"] = [];
	const spool_lock = {
		release: async () => {
			released.push({ started: spool.started, landed: spool.landed });
			await taken.lock.release();
		},
	};
	const app = fx.build({
		spool,
		spool_lock,
		io_timer: timer,
		logger: fakeLogger(),
	});
	await app.ready();
	failing.goDown();
	holdSpoolWrites();
	const { callId, res } = await startCall(app, "sb1r1-late-write");
	expect(res.statusCode).toBe(200);
	await app.inject({
		method: "POST",
		url: `/v1/calls/${callId}/input`,
		headers: AUTH,
		payload: { kind: "speech", text: NAME },
	});
	return { app, spool, timer, lock: taken.lock, fx, released };
}

const lockFile = (s: Scene) => join(s.fx.spoolDir, START_LOCK_FILE);

describe("SB-1 r1 B2 the start-up lock is released only after this process's last spool write", () => {
	test("SB-1 r1 B2 a spool write still in flight at close: the release waits for it to land; every write started had landed when the lock was released", async () => {
		const s = await scene();
		const closing = s.app.close();
		let closed = false;
		void closing.finally(() => {
			closed = true;
		});
		// Fire the timer for the call's own bounds, but never once the release waits for the spool.
		for (;;) {
			await until(() => closed || s.spool.idleAsked || s.timer.waiting > 0);
			if (closed || s.spool.idleAsked) break;
			s.timer.fireAll();
		}
		expect(s.spool.started, "a spool write was started").toBeGreaterThan(0);
		gate.open();
		await closing;
		await until(() => s.spool.landed === s.spool.started);
		expect(s.released).toEqual([
			{ started: s.spool.started, landed: s.spool.started },
		]);
		expect(existsSync(lockFile(s))).toBe(false);
		expect(
			logged.filter((l) => l.fields.event === "spool_start_lock_kept"),
		).toEqual([]);
	});

	test("SB-1 r1 B2 a spool write that never lands before the bound: close returns, the lock stays on disk, and one log line with no caller data says so", async () => {
		const s = await scene();
		await settleFiring(s.app.close(), s.timer);
		expect(s.spool.landed).toBeLessThan(s.spool.started);
		expect(s.released).toEqual([]);
		expect(JSON.parse(readFileSync(lockFile(s), "utf8")).token).toBe(
			s.lock.token,
		);
		const kept = logged.filter(
			(l) => l.fields.event === "spool_start_lock_kept",
		);
		expect(kept).toHaveLength(1);
		expect(kept[0]?.level).toBe("warn");
		expect(Object.keys(kept[0]?.fields ?? {})).toEqual(["event"]);
		expect(JSON.stringify(logged)).not.toContain("Zorbo");
		// The write lands later; the lock is this process's until it is gone (removed here by hand).
		gate.open();
		await until(() => s.spool.landed === s.spool.started);
		await s.lock.release();
	});
});

describe("SB-1 r1 B2 releaseAfterLastWrite on its own", () => {
	test("SB-1 r1 B2 no lock: nothing happens, nothing is logged", async () => {
		const timer = new GatedTimer();
		await releaseAfterLastWrite(
			{ spool: new FileLeadSpool("/nonexistent-sb1r1"), io_timer: timer },
			fakeLogger(),
		);
		expect(timer.requested).toEqual([]);
		expect(logged).toEqual([]);
	});

	test("SB-1 r1 B2 a spool that cannot say when its writes have landed: the lock is kept, with one log line (fail closed)", async () => {
		const timer = new GatedTimer();
		const released: string[] = [];
		await releaseAfterLastWrite(
			{
				spool: {
					append: async () => {},
					readPending: async () => ({ records: [], corrupt_lines: [] }),
					markReplayed: async () => {},
				},
				spool_lock: {
					release: async () => {
						released.push("released");
					},
				},
				io_timer: timer,
			},
			fakeLogger(),
		);
		expect(released).toEqual([]);
		expect(logged.map((l) => l.fields)).toEqual([
			{ event: "spool_start_lock_kept" },
		]);
	});

	test("SB-1 r2 C1 (supersedes r1's seal test) a write queued after idle() resolved: writing() says so at the check, the release waits again, and releases once nothing is writing", async () => {
		const steps: string[] = [];
		const writing = [true, false];
		await releaseAfterLastWrite(
			{
				spool: {
					append: async () => {},
					readPending: async () => ({ records: [], corrupt_lines: [] }),
					markReplayed: async () => {},
					idle: async () => {
						steps.push("idle");
					},
					writing: () => {
						const now = writing.shift() ?? false;
						steps.push(`writing ${now}`);
						return now;
					},
				},
				spool_lock: {
					release: async () => {
						steps.push("released");
					},
				},
				io_timer: new GatedTimer(),
				capture_work: new CaptureWork(),
			},
			fakeLogger(),
		);
		expect(steps).toEqual([
			"writing true",
			"idle",
			"writing false",
			"released",
		]);
	});

	test("SB-1 r2 C1 (supersedes r1's seal test) an idle file spool: released at once, and a later write still lands (nothing refuses a write)", async () => {
		const fx = await createBrainFixture();
		cleanup.push(() => fx.close());
		const spool = new FileLeadSpool(fx.spoolDir);
		const released: string[] = [];
		await releaseAfterLastWrite(
			{
				spool,
				spool_lock: {
					release: async () => {
						released.push("released");
					},
				},
				io_timer: new GatedTimer(),
				capture_work: new CaptureWork(),
			},
			fakeLogger(),
		);
		expect(released).toEqual(["released"]);
		await spool.append({
			spool_id: "00000000-0000-4000-8000-000000000001",
			recorded_at: "2026-11-17T10:00:00.000Z",
			call: {
				provider: "sim",
				provider_call_id: "pc",
				from_e164: null,
				to_e164: null,
			},
			captured: {},
			turns: [],
			reason: "db_unavailable",
		});
		expect(readFileSync(join(fx.spoolDir, "leads.jsonl"), "utf8")).toContain(
			"00000000-0000-4000-8000-000000000001",
		);
	});
});
