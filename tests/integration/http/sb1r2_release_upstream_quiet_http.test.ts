// Sweep SB-1, fix round 2, C1 (the round-1 check's SBC-1): nothing at shutdown refuses a spool
// write, and the start-up lock is released only when nothing of this process can still reach the
// spool. Invariant 7: a late line may land; a lead's words are never lost.
//
// The reviewer's scenario, as a pin: the database is down and the spool refuses (ENOSPC) when the
// call ends, so the capture stays with the keeper of ended calls. Then the spool comes up and the
// database hangs (a stalled connection). Close: the keeper's last try asks the injected timer for
// its bound (A), and its inner database attempt asks for its own (B). A fires: the keeper gives
// the try up and close goes on, but the inner attempt is still pending. The release asks for its
// bound (C) and waits; C fires while B has not: the lock is KEPT (on disk when close returns) with
// one warning line, and nothing is refused. Then B fires, the retry falls through to the spool,
// and the words land. In round 1 the spool was sealed here and the words were refused.
//
// Second: a sweep still running at close (its orphan pass waits on the hung database) keeps the
// lock the same way.
//
// Ordering is by the injected timer (fired one request at a time, by the order they were asked)
// and by awaited conditions; nothing waits for time.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Logger } from "pino";
import { afterEach, describe, expect, test } from "vitest";
import { ScriptedLlmClient } from "../../../src/adapters/llm/scripted.js";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { START_LOCK_FILE } from "../../../src/adapters/spool/start_lock.js";
import type { Database } from "../../../src/db/client.js";
import { DependencyUnavailableError } from "../../../src/receptionist/dependency_error.js";
import { createTestDatabase } from "../../support/db.js";
import { until } from "../../support/until.js";
import { createTestDeps } from "../services/support.js";
import { AUTH, createBrainFixture, startCall } from "./brain_support.js";

const QUERIES = new Set([
	"select",
	"selectDistinct",
	"selectDistinctOn",
	"insert",
	"update",
	"delete",
	"execute",
	"transaction",
	"with",
	"$with",
	"$count",
	"query",
]);

/** A query that never settles: every builder step returns it again, and awaiting it never ends. */
const STUCK: unknown = new Proxy(() => undefined, {
	get: (_target, prop) => (prop === "then" ? () => undefined : STUCK),
	apply: () => STUCK,
});

/** The real test database behind a switch: up, down (every query throws) or hung (never settles). */
function switchedDb(real: Database): {
	db: Database;
	state: { mode: "up" | "down" | "hang" };
} {
	const state = { mode: "up" as "up" | "down" | "hang" };
	const db = new Proxy(real, {
		get(target, prop, receiver) {
			if (typeof prop === "string" && QUERIES.has(prop)) {
				if (state.mode === "down")
					return () => {
						throw new DependencyUnavailableError("simulated outage");
					};
				if (state.mode === "hang") return () => STUCK;
			}
			const value = Reflect.get(target, prop, receiver) as unknown;
			return typeof value === "function"
				? (value as (...a: unknown[]) => unknown).bind(target)
				: value;
		},
	});
	return { db: db as Database, state };
}

/** An injected timer whose requests are fired one at a time, in the order they were asked. */
class OrderedTimer {
	readonly pending: (() => void)[] = [];
	after(_ms: number): Promise<void> {
		return new Promise<void>((resolve) => {
			this.pending.push(resolve);
		});
	}
	fire(index: number): void {
		const [fire] = this.pending.splice(index, 1);
		if (fire === undefined) throw new Error(`no timer request at ${index}`);
		fire();
	}
	fireAll(): void {
		for (const fire of this.pending.splice(0)) fire();
	}
}

/** The real file spool, refusing every append (ENOSPC) while `down`. */
class SwitchedSpool extends FileLeadSpool {
	down = true;
	override async append(record: SpoolRecord): Promise<void> {
		if (this.down) {
			const error = new Error("no space left") as NodeJS.ErrnoException;
			error.code = "ENOSPC";
			throw error;
		}
		await super.append(record);
	}
}

const logged: { level: string; fields: Record<string, unknown> }[] = [];
function fakeLogger(): Logger {
	const logger: Record<string, unknown> = {};
	for (const level of ["trace", "debug", "info", "warn", "error", "fatal"])
		logger[level] = (fields: unknown): void => {
			if (fields !== null && typeof fields === "object")
				logged.push({ level, fields: fields as Record<string, unknown> });
		};
	logger.child = () => logger;
	return logger as unknown as Logger;
}

const NAME = "Zorbo Testcaller";
let cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
	for (const step of cleanup.reverse()) await step().catch(() => undefined);
	cleanup = [];
	logged.length = 0;
});

const kept = () =>
	logged.filter((l) => l.fields.event === "spool_start_lock_kept");

async function scene() {
	const real = await createTestDatabase();
	cleanup.push(() => real.close());
	const { db, state } = switchedDb(real.db);
	const base = await createTestDeps();
	cleanup.push(() => base.close());
	const fx = await createBrainFixture({
		llm: new ScriptedLlmClient([]),
		services: { ...base, db },
	});
	cleanup.push(() => fx.close());
	const timer = new OrderedTimer();
	cleanup.push(async () => timer.fireAll());
	const spool = new SwitchedSpool(fx.spoolDir);
	const taken = await spool.takeStartLock();
	if (taken.status !== "held") throw new Error("the lock was not taken");
	cleanup.push(() => taken.lock.release());
	const released: string[] = [];
	const spool_lock = {
		release: async () => {
			released.push("released");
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
	const lockPath = join(fx.spoolDir, START_LOCK_FILE);
	const spoolText = () => {
		const path = join(fx.spoolDir, "leads.jsonl");
		return existsSync(path) ? readFileSync(path, "utf8") : "";
	};
	return { app, state, timer, spool, taken, released, lockPath, spoolText };
}

/** Waits for `promise`, firing every timer request while it is pending. */
async function settle<T>(promise: Promise<T>, timer: OrderedTimer): Promise<T> {
	let done = false;
	const settled = promise.finally(() => {
		done = true;
	});
	settled.catch(() => undefined);
	for (;;) {
		await until(() => done || timer.pending.length > 0);
		if (done) return settled;
		timer.fireAll();
	}
}

describe("SB-1 r2 C1 the lock is released only when nothing of this process can still reach the spool; no write is refused", () => {
	test("SB-1 r2 C1 the reviewer's scenario: the keeper's bound passes, then the release's; the lock is kept with one line; the inner database bound passes and the words LAND in the spool", async () => {
		const s = await scene();
		s.state.mode = "down";
		const { callId, res } = await startCall(s.app, "sb1r2-keeper");
		expect(res.statusCode).toBe(200);
		await s.app.inject({
			method: "POST",
			url: `/v1/calls/${callId}/input`,
			headers: AUTH,
			payload: { kind: "speech", text: NAME },
		});
		const end = await settle(
			s.app.inject({
				method: "POST",
				url: `/v1/calls/${callId}/end`,
				headers: AUTH,
				payload: { reason: "caller_hangup" },
			}),
			s.timer,
		);
		expect(end.statusCode).toBe(200);
		expect(
			logged.some((l) => l.fields.event === "spool_capture_unwritten"),
			"precondition: the capture is with the keeper",
		).toBe(true);
		s.timer.fireAll(); // bounds of settled work only; nothing waits on them
		s.spool.down = false; // the spool works again
		s.state.mode = "hang"; // the database stalls
		let closed = false;
		const closing = s.app.close().finally(() => {
			closed = true;
		});
		// A: the keeper's bound on its last try; B: the inner database attempt's bound.
		await until(() => s.timer.pending.length >= 2);
		s.timer.fire(0); // A
		// C: the release's own bound (requested after A passed); B is still pending at index 0.
		await until(() => closed || s.timer.pending.length >= 2);
		expect(closed, "close waits on the release's bound").toBe(false);
		expect(existsSync(s.lockPath), "the lock is held while it waits").toBe(
			true,
		);
		s.timer.fire(1); // C
		await closing;
		expect(s.released, "the lock was not released").toEqual([]);
		expect(
			existsSync(s.lockPath),
			"the lock is still on disk when close returns",
		).toBe(true);
		expect(
			JSON.parse(readFileSync(s.lockPath, "utf8")).token,
			"the lock is this process's",
		).toBe(s.taken.lock.token);
		expect(kept(), "one line says the lock is kept").toHaveLength(1);
		expect(kept()[0]?.level).toBe("warn");
		expect(Object.keys(kept()[0]?.fields ?? {})).toEqual(["event"]);
		expect(s.spoolText()).not.toContain("Zorbo");
		s.timer.fire(0); // B: the inner database attempt gives up; the retry tries the spool
		await until(() => s.spoolText().includes(NAME));
		expect(s.spoolText(), "the words landed in the spool").toContain(NAME);
		expect(kept(), "the kept line is logged once").toHaveLength(1);
		expect(JSON.stringify(kept())).not.toContain("Zorbo");
	});

	test("SB-1 r2 C1 a sweep still running at close (its orphan pass waits on the hung database): the lock is kept, with one line", async () => {
		const s = await scene();
		s.state.mode = "hang";
		let swept = false;
		void s.app.brain.sweepIdle().finally(() => {
			swept = true;
		});
		let closed = false;
		const closing = s.app.close().finally(() => {
			closed = true;
		});
		await until(() => closed || s.timer.pending.length >= 1);
		expect(closed, "close waits on the release's bound").toBe(false);
		expect(swept, "precondition: the sweep is still running").toBe(false);
		s.timer.fireAll();
		await closing;
		expect(s.released).toEqual([]);
		expect(existsSync(s.lockPath), "the lock is still on disk").toBe(true);
		expect(kept()).toHaveLength(1);
	});

	test("SB-1 r2 C1 with nothing outstanding the release does not wait on its bound: the lock is released at close", async () => {
		const s = await scene();
		let closed = false;
		const closing = s.app.close().finally(() => {
			closed = true;
		});
		await until(() => closed || s.released.length > 0);
		await closing;
		expect(s.released).toEqual(["released"]);
		expect(existsSync(s.lockPath)).toBe(false);
		expect(kept()).toEqual([]);
	});
});
