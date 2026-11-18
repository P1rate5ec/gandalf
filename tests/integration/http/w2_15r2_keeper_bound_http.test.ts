// Task 15 round 2 (security re-review ER-1 and ER-6), at the HTTP brain.
//
// EC-10 (ER-1): nothing at the end of a call waits without limit on spool input or output.
// - `/end` answers although the call's spool append never settles (the capture goes to the keeper);
// - one stuck entry in the keeper does not block another call's capture retry, late input for
//   other calls, or the pass that closes orphaned actions: these happen while the stuck append is
//   still pending and WITHOUT the injected timer firing (a stuck entry blocks no other);
// - late input for the stuck call itself is answered and kept, and shutdown finishes, each within
//   the bound of the injected timer (the test fires it whenever something waits on it).
// The bound is the injected `io_timer` (see tests/unit/receptionist/w2_15r2_support.ts), passed
// to the brain as `BrainAppDeps.io_timer` (not yet a field: a cast in `open()` below). Today every
// one of these waits on the stuck append: the failing tests fail by their own timeout (300 s), and
// the test never waits for real time otherwise.
//
// EC-13 (ER-6): a capture retry tries the database first when the database is back. With the
// database back after a minute and the spool still down, the call's words, captured details,
// urgent mark and callback request are stored through the normal end-of-call path for a spooled
// call (the spool import: one call row, its turns, the unverified details, the callback task, the
// urgent flag and task), once; the keeper then stops retrying; when the spool comes back later,
// nothing is written again. Today the keeper retries only through the spool.
import { and, eq } from "drizzle-orm";
import type { Logger } from "pino";
import { afterEach, describe, expect, test } from "vitest";
import { ScriptedLlmClient } from "../../../src/adapters/llm/scripted.js";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import {
	calls,
	callTurns,
	contacts,
	pendingActions,
	tasks,
} from "../../../src/db/schema.js";
import type { BrainApp, BrainAppDeps } from "../../../src/http/brain/app.js";
import { startCall as startServiceCall } from "../../../src/services/calls.js";
import { propose } from "../../../src/services/pending_actions.js";
import { createFailingTestDatabase } from "../../support/failing_db.js";
import { until } from "../../support/until.js";
import { EMERGENCY } from "../../unit/receptionist/w2_13b_never_unscreened_support.js";
import {
	GatedTimer,
	hold,
	MAX_IO_BOUND_MS,
	settleFiring,
	untilAsync,
} from "../../unit/receptionist/w2_15r2_support.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import {
	AUTH,
	type BrainFixture,
	createBrainFixture,
	startCall,
} from "./brain_support.js";

// A hang guard, never an assertion (D-058): raised from 30000 ms on 2026-11-17 after a load-only timeout.
const HANG_GUARD_MS = 300_000;
const TICK_MS = 30_000;
const NAME = "Zorbo Testcaller";

/**
 * A spool that refuses appends with ENOSPC while `down`; appends of the calls in `stuck` never
 * settle until the test ends. Counts attempts per provider call id.
 */
class ControlledSpool extends FileLeadSpool {
	down = true;
	readonly stuck = new Set<string>();
	readonly attempts = new Map<string, number>();
	readonly hang = hold();
	override async append(record: SpoolRecord): Promise<void> {
		const id = record.call.provider_call_id;
		this.attempts.set(id, (this.attempts.get(id) ?? 0) + 1);
		if (this.stuck.has(id)) {
			await this.hang.wait;
			throw new Error("released when the test ends");
		}
		if (this.down) {
			const error = new Error("no space") as NodeJS.ErrnoException;
			error.code = "ENOSPC";
			throw error;
		}
		return super.append(record);
	}
	tries(id: string): number {
		return this.attempts.get(id) ?? 0;
	}
}

interface Entry {
	level: string;
	fields: Record<string, unknown>;
}

let fx: BrainFixture | undefined;
let base: TestDeps | undefined;
let failing: Awaited<ReturnType<typeof createFailingTestDatabase>> | undefined;
let app: BrainApp | undefined;
let spool: ControlledSpool | undefined;
let timer = new GatedTimer();
let closed = false;
const logged: Entry[] = [];

afterEach(async () => {
	spool?.stuck.clear();
	spool?.hang.release();
	timer.fireAll();
	failing?.goUp();
	if (!closed && app !== undefined)
		await settleFiring(app.close(), timer).catch(() => undefined);
	await fx?.close();
	await base?.close();
	await failing?.close();
	fx = undefined;
	base = undefined;
	failing = undefined;
	app = undefined;
	spool = undefined;
	closed = false;
	timer = new GatedTimer();
	logged.length = 0;
});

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

/** The brain on a database that is down, a controlled spool and the injected timer. */
async function open(limits?: Record<string, number>): Promise<ControlledSpool> {
	failing = await createFailingTestDatabase();
	base = await createTestDeps();
	fx = await createBrainFixture({
		llm: new ScriptedLlmClient([]),
		services: { ...base, db: failing.db },
	});
	spool = new ControlledSpool(fx.spoolDir);
	const overrides = {
		spool,
		logger: fakeLogger(),
		io_timer: timer,
		...(limits === undefined ? {} : { limits }),
	} as Partial<BrainAppDeps>;
	app = fx.build(overrides);
	await app.ready();
	failing.goDown();
	return spool;
}

function post(url: string, payload: object) {
	return (app as BrainApp).inject({
		method: "POST",
		url,
		headers: AUTH,
		payload,
	});
}

/** A call that says `words` and is ended; `/end` is awaited with the timer fired as needed. */
async function callAndEnd(pcid: string, words: string[] = [NAME]) {
	const { callId, res } = await startCall(app as BrainApp, pcid);
	expect(res.statusCode).toBe(200);
	for (const text of words)
		expect(
			(await post(`/v1/calls/${callId}/input`, { kind: "speech", text }))
				.statusCode,
		).toBe(200);
	const ended = await settleFiring(
		post(`/v1/calls/${callId}/end`, { reason: "caller_hangup" }),
		timer,
	);
	return { callId, ended };
}

/** Starts the brain's scheduled tick without waiting for it. */
function tickInBackground(): { done: () => boolean; finished: Promise<void> } {
	const state = { done: false };
	const finished = (fx as BrainFixture).scheduler.tick().finally(() => {
		state.done = true;
	});
	finished.catch(() => undefined);
	return { done: () => state.done, finished };
}

/** Advances the clock by `ms` in 30 s steps, each tick awaited with the timer fired as needed. */
async function elapse(ms: number): Promise<void> {
	for (let done = 0; done < ms; done += TICK_MS) {
		(base as TestDeps).clock.advance(Math.min(TICK_MS, ms - done));
		await settleFiring((fx as BrainFixture).scheduler.tick(), timer);
	}
}

async function recordOf(pcid: string): Promise<SpoolRecord | undefined> {
	const { records } = await new FileLeadSpool(
		(fx as BrainFixture).spoolDir,
	).readPending();
	return records.find((r) => r.call.provider_call_id === pcid);
}

const callerTexts = (record: SpoolRecord | undefined) =>
	(record?.turns ?? []).filter((t) => t.role === "caller").map((t) => t.text);

function expectBoundedByTimer(): void {
	for (const ms of timer.requested) {
		expect(ms).toBeGreaterThan(0);
		expect(ms).toBeLessThanOrEqual(MAX_IO_BOUND_MS);
	}
}

describe("EC-10 (ER-1): one stuck spool append blocks nothing else at the end of a call", () => {
	test(
		"EC-10b: /end answers although the call's spool append never settles; the call stays kept for late input",
		async () => {
			const s = await open();
			s.stuck.add("stuck-a");
			const { callId, ended } = await callAndEnd("stuck-a");
			expect(ended.statusCode).toBe(200);
			expect(timer.requested.length).toBeGreaterThan(0);
			expectBoundedByTimer();
			const late = await settleFiring(
				post(`/v1/calls/${callId}/input`, {
					kind: "speech",
					text: "Hello?",
				}),
				timer,
			);
			expect(late.statusCode).toBe(202);
		},
		HANG_GUARD_MS,
	);

	test(
		"EC-10c: while call A's capture retry is stuck, call B's retry runs and lands (no timer fired)",
		async () => {
			const s = await open();
			await callAndEnd("stuck-a");
			await callAndEnd("free-b");
			s.stuck.add("stuck-a");
			s.down = false;
			(base as TestDeps).clock.advance(TICK_MS);
			tickInBackground();
			await until(() => s.tries("stuck-a") > 3); // A's retry has started and hangs
			await until(() => s.tries("free-b") > 3);
			await untilAsync(async () => (await recordOf("free-b")) !== undefined);
			expect(callerTexts(await recordOf("free-b"))).toContain(NAME);
		},
		HANG_GUARD_MS,
	);

	test(
		"EC-10d: late input for the stuck call itself is answered (202) and kept",
		async () => {
			const s = await open();
			const a = await callAndEnd("stuck-a");
			s.stuck.add("stuck-a");
			(base as TestDeps).clock.advance(TICK_MS);
			tickInBackground();
			await until(() => s.tries("stuck-a") > 3);
			const late = await settleFiring(
				post(`/v1/calls/${a.callId}/input`, {
					kind: "speech",
					text: "Also the side gate.",
				}),
				timer,
			);
			expect(late.statusCode).toBe(202);
			// The spool recovers: the record the keeper writes carries the late words.
			s.stuck.clear();
			s.hang.release();
			s.down = false;
			await elapse(5 * 60_000);
			expect(callerTexts(await recordOf("stuck-a"))).toEqual(
				expect.arrayContaining([NAME, "Also the side gate."]),
			);
		},
		HANG_GUARD_MS,
	);

	test(
		"EC-10e (regression pin): late input for another call is answered (202) while call A's retry is stuck (no timer fired)",
		async () => {
			const s = await open();
			await callAndEnd("stuck-a");
			const b = await callAndEnd("free-b");
			s.stuck.add("stuck-a");
			s.down = false;
			(base as TestDeps).clock.advance(TICK_MS);
			tickInBackground();
			await until(() => s.tries("stuck-a") > 3);
			const late = await post(`/v1/calls/${b.callId}/input`, {
				kind: "speech",
				text: "Thanks.",
			});
			expect(late.statusCode).toBe(202);
		},
		HANG_GUARD_MS,
	);

	test(
		"EC-10f: the pass that closes orphaned actions runs while call A's retry is stuck (no timer fired)",
		async () => {
			const s = await open({ idle_session_ms: 60_000 });
			// An orphan: an open call row of an earlier process, with a proposal pending.
			(failing as NonNullable<typeof failing>).goUp();
			const services = {
				...(base as TestDeps),
				db: (failing as NonNullable<typeof failing>).db,
			};
			const { call } = await startServiceCall(services, {
				provider: "testvoice",
				provider_call_id: "orphan-1",
				from_e164: null,
				to_e164: null,
				is_simulated: false,
			});
			const { action_id } = await propose(services, {
				call_id: call.id,
				tool_name: "book_appointment",
				payload: { starts_at: "2030-01-07T16:00:00.000Z" },
				read_back: "I can book that.",
			});
			(failing as NonNullable<typeof failing>).goDown();
			await callAndEnd("stuck-a");
			s.stuck.add("stuck-a");
			(base as TestDeps).clock.advance(TICK_MS);
			tickInBackground();
			await until(() => s.tries("stuck-a") > 3);
			(failing as NonNullable<typeof failing>).goUp();
			(base as TestDeps).clock.advance(2 * 60_000);
			tickInBackground();
			const db = (failing as NonNullable<typeof failing>).db;
			const status = async () =>
				(
					await db
						.select()
						.from(pendingActions)
						.where(eq(pendingActions.id, action_id))
				)[0]?.status;
			await untilAsync(async () => (await status()) === "expired");
			expect(await status()).toBe("expired");
		},
		HANG_GUARD_MS,
	);

	test(
		"EC-10g: shutdown finishes with call A's append stuck: one last try, then spool_capture_abandoned at error level",
		async () => {
			const s = await open();
			const a = await callAndEnd("stuck-a");
			s.stuck.add("stuck-a");
			const before = s.tries("stuck-a");
			await settleFiring((app as BrainApp).close(), timer);
			closed = true;
			expect(s.tries("stuck-a"), "one last try at shutdown").toBeGreaterThan(
				before,
			);
			const abandoned = logged.filter(
				(e) => e.fields.event === "spool_capture_abandoned",
			);
			expect(abandoned.map((e) => [e.level, e.fields.call_id])).toEqual([
				["error", a.callId],
			]);
			expectBoundedByTimer();
		},
		HANG_GUARD_MS,
	);
});

describe("EC-13 (ER-6): a capture retry tries the database first when it is back", () => {
	async function storedOf(pcid: string) {
		const db = (failing as NonNullable<typeof failing>).db;
		const rows = await db
			.select()
			.from(calls)
			.where(eq(calls.providerCallId, pcid));
		const call = rows[0];
		const taskRows =
			call === undefined
				? []
				: await db.select().from(tasks).where(eq(tasks.callId, call.id));
		const turns =
			call === undefined
				? []
				: await db
						.select()
						.from(callTurns)
						.where(
							and(eq(callTurns.callId, call.id), eq(callTurns.role, "caller")),
						);
		const contact =
			call?.contactId == null
				? undefined
				: (
						await db
							.select()
							.from(contacts)
							.where(eq(contacts.id, call.contactId))
					)[0];
		return {
			calls: rows.length,
			urgent: call?.urgent ?? false,
			callerTexts: turns.map((t) => t.text),
			name: contact?.fullName ?? null,
			urgentTasks: taskRows.filter((t) => t.kind === "urgent").length,
			callbackTasks: taskRows.filter((t) => t.kind === "callback").length,
			tasks: taskRows.length,
			turns: turns.length,
		};
	}

	test(
		"EC-13: database back after a minute, spool still down: the call is stored once through the end-of-call path, the keeper stops, and nothing is written again when the spool returns",
		async () => {
			const s = await open();
			await callAndEnd("db-first", [`my name is ${NAME}`, EMERGENCY]);
			await elapse(60_000);
			(failing as NonNullable<typeof failing>).goUp();
			await elapse(5 * 60_000);
			const stored = await storedOf("db-first");
			expect(stored.calls, "one call row").toBe(1);
			expect(stored.callerTexts).toEqual(
				expect.arrayContaining([`my name is ${NAME}`, EMERGENCY]),
			);
			expect(stored.name).toBe(NAME);
			expect(stored.urgent).toBe(true);
			expect(stored.urgentTasks).toBe(1);
			expect(stored.callbackTasks).toBe(1);
			// The keeper stopped: no more spool attempts, nothing more stored.
			const tries = s.tries("db-first");
			await elapse(10 * 60_000);
			expect(s.tries("db-first")).toBe(tries);
			expect(await storedOf("db-first")).toEqual(stored);
			// The spool comes back: nothing is written twice.
			s.down = false;
			await elapse(10 * 60_000);
			expect(await recordOf("db-first")).toBeUndefined();
			expect(await storedOf("db-first")).toEqual(stored);
		},
		HANG_GUARD_MS * 2,
	);
});
