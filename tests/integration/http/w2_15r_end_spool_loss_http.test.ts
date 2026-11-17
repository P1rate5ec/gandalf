// Task 15 rebuild (D-027), EC-8 with the security review's finding OR-4
// (stages/07_review/output/2026-11-16-w2-13r-outage-review.md): through HTTP, a spool write that
// fails at the end of a call must not lose the call. Today the session tries three times in about
// a quarter of a second (real timers in finalize.ts), logs a warning, `/end` answers 200, the
// brain deletes the session and late input gets 404: the capture is gone.
//
// Coordinator's ruling, pinned here: the capture outlives end() until a write lands, kept by the
// brain and retried on a bounded schedule driven by the injected clock (the services' ManualClock
// and the brain's scheduler tick, never a real timer); the failure is logged at error level with
// the call id and no caller data; a call whose capture could never be written is not forgotten
// silently; late input for such a call is still screened and kept.
//
// The test author's choices (FOR THE COORDINATOR TO CHECK):
// - `/end` still answers 200 (the transport is done with the call; the brain owns the capture).
// - When the end's own tries all failed, ONE error-level log entry `spool_capture_unwritten`
//   (call_id, no caller data). The per-attempt `warn` `spool_write_failed` of OP-9c may stay.
// - Retries ride the brain's scheduled tick (`IdleScheduler`, the idle sweep's tick) and are due
//   by the services' clock. Bound: the brain keeps retrying for at least 10 minutes after the end
//   and gives up no later than 1 hour after it. A write lands at the first due tick once the spool
//   takes writes again (within 5 minutes, at the 30 s tick the fixture's sweep interval gives).
// - The final visible outcome for a capture that could never be written: ONE error-level log
//   entry `spool_capture_abandoned` (call_id and spool attempt count; no caller data), after which
//   the brain makes no more attempts and frees the capture. The same entry is logged if the brain
//   shuts down (app close) with a capture still unwritten, after one last try. The database is
//   down, so no owner task can be stored: the log is the existing convention (OP-9's ruling).
// - Late input within the grace (EC-8, `late_input_grace_ms`, default 60 s) for such a call is
//   202 `{"code":"call_ended"}`, screened (an emergency marks the record urgent) and folded into
//   the record the retry writes.
import type { Logger } from "pino";
import { afterEach, describe, expect, test } from "vitest";
import { ScriptedLlmClient } from "../../../src/adapters/llm/scripted.js";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import type { BrainApp } from "../../../src/http/brain/app.js";
import { createFailingTestDatabase } from "../../support/failing_db.js";
import { EMERGENCY } from "../../unit/receptionist/w2_13b_never_unscreened_support.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import {
	AUTH,
	type BrainFixture,
	createBrainFixture,
	startCall,
} from "./brain_support.js";

const NAME = "Zorbo Testcaller";
const PROVIDER_CALL_ID = "spool-loss-1";
const TICK_MS = 30_000;

/** A spool that refuses every append with ENOSPC while `down`; counts every attempt. */
class ControlledSpool extends FileLeadSpool {
	down = true;
	attempts = 0;
	override async append(record: SpoolRecord): Promise<void> {
		this.attempts += 1;
		if (this.down) {
			const error = new Error(
				"no space left on device",
			) as NodeJS.ErrnoException;
			error.code = "ENOSPC";
			throw error;
		}
		return super.append(record);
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
let closed = false;
const logged: Entry[] = [];

afterEach(async () => {
	failing?.goUp();
	if (!closed) await app?.close();
	await fx?.close();
	await base?.close();
	await failing?.close();
	fx = undefined;
	base = undefined;
	failing = undefined;
	app = undefined;
	closed = false;
	logged.length = 0;
});

function fakeLogger(): Logger {
	const at =
		(level: string) =>
		(fields: unknown): void => {
			if (fields !== null && typeof fields === "object")
				logged.push({ level, fields: fields as Record<string, unknown> });
		};
	const logger: Record<string, unknown> = {
		trace: at("trace"),
		debug: at("debug"),
		info: at("info"),
		warn: at("warn"),
		error: at("error"),
		fatal: at("fatal"),
	};
	logger.child = () => logger;
	return logger as unknown as Logger;
}

const errorEvents = (event: string) =>
	logged.filter(
		(e) =>
			(e.level === "error" || e.level === "fatal") && e.fields.event === event,
	);

/**
 * The database is down and the spool refuses writes: a call says its name, then `/end`.
 * Returns once `/end` answered; the spool writes into the fixture's spool directory.
 */
async function callEndedWithSpoolDown() {
	failing = await createFailingTestDatabase();
	base = await createTestDeps();
	fx = await createBrainFixture({
		llm: new ScriptedLlmClient([]),
		services: { ...base, db: failing.db },
	});
	const spool = new ControlledSpool(fx.spoolDir);
	app = fx.build({ spool, logger: fakeLogger() });
	await app.ready();
	failing.goDown();
	const { callId, res } = await startCall(app, PROVIDER_CALL_ID);
	expect(res.statusCode).toBe(200); // spool mode: the brain issued the handle
	expect((await post(`/v1/calls/${callId}/input`, NAME)).statusCode).toBe(200);
	const ended = await (app as BrainApp).inject({
		method: "POST",
		url: `/v1/calls/${callId}/end`,
		headers: AUTH,
		payload: { reason: "caller_hangup" },
	});
	const attemptsAtEnd = spool.attempts;
	expect(attemptsAtEnd, "setup guard: the end tried the spool").toBeGreaterThan(
		0,
	);
	return { spool, callId, ended, attemptsAtEnd };
}

function post(url: string, text: string) {
	return (app as BrainApp).inject({
		method: "POST",
		url,
		headers: AUTH,
		payload: { kind: "speech", text },
	});
}

/** Advances the services' clock by `ms` in 30 s steps, running the brain's tick at each step. */
async function elapse(ms: number): Promise<void> {
	const clock = (base as TestDeps).clock;
	for (let done = 0; done < ms; done += TICK_MS) {
		clock.advance(Math.min(TICK_MS, ms - done));
		await (fx as BrainFixture).scheduler.tick();
	}
}

/** The call's record as the replay would read it (the last valid attempt of its spool_id). */
async function recordOfCall(): Promise<SpoolRecord | undefined> {
	const { records } = await new FileLeadSpool(
		(fx as BrainFixture).spoolDir,
	).readPending();
	return records.find((r) => r.call.provider_call_id === PROVIDER_CALL_ID);
}

const callerTexts = (record: SpoolRecord | undefined) =>
	(record?.turns ?? []).filter((t) => t.role === "caller").map((t) => t.text);

function expectNoCallerData(entries: Entry[]): void {
	const json = JSON.stringify(entries);
	for (const value of [NAME, "Zorbo", EMERGENCY, "ENOSPC", "no space"])
		expect(json).not.toContain(value);
}

describe("EC-8 / OR-4: a spool write that fails at the end of a call does not lose the call", () => {
	test("EC-8g: the capture outlives /end; once the spool takes writes again, the brain's clock-driven retry writes it; the failure is logged once at error level", async () => {
		const { spool, callId, ended } = await callEndedWithSpoolDown();
		expect(ended.statusCode).toBe(200);
		expect(await recordOfCall(), "setup guard: nothing written yet").toBe(
			undefined,
		);
		spool.down = false;
		await elapse(5 * 60_000);
		const record = await recordOfCall();
		expect(record, "the brain's retry wrote the call").toBeDefined();
		expect(callerTexts(record)).toContain(NAME);
		const unwritten = errorEvents("spool_capture_unwritten");
		expect(
			unwritten,
			"one error-level entry for the unwritten end",
		).toHaveLength(1);
		expect(unwritten[0]?.fields.call_id).toBe(callId);
		expectNoCallerData(logged);
		expect(errorEvents("spool_capture_abandoned")).toEqual([]);
		// Written once is enough: later ticks make no more attempts for this call.
		const after = spool.attempts;
		await elapse(10 * 60_000);
		expect(spool.attempts).toBe(after);
	});

	test("EC-8h: late input within the grace for a call whose capture is unwritten is taken (202), screened and folded into the record the retry writes", async () => {
		const { spool, callId } = await callEndedWithSpoolDown();
		(base as TestDeps).clock.advance(10_000);
		const late = await post(`/v1/calls/${callId}/input`, EMERGENCY);
		expect(late.statusCode).toBe(202);
		expect(late.json()).toEqual({ code: "call_ended" });
		spool.down = false;
		await elapse(5 * 60_000);
		const record = await recordOfCall();
		expect(callerTexts(record), "the words said before the end").toContain(
			NAME,
		);
		expect(callerTexts(record), "the emergency said after it").toContain(
			EMERGENCY,
		);
		expect(record?.urgent, "screened: the emergency marks the record").toBe(
			true,
		);
	});

	test("EC-8i: a capture that can never be written is retried for at least 10 minutes, given up within 1 hour with one error-level spool_capture_abandoned entry, and then left alone", async () => {
		const { spool, callId, attemptsAtEnd } = await callEndedWithSpoolDown();
		await elapse(10 * 60_000);
		expect(
			spool.attempts,
			"the brain retried after the end, on its clock",
		).toBeGreaterThan(attemptsAtEnd);
		expect(
			errorEvents("spool_capture_abandoned"),
			"not given up before 10 minutes",
		).toEqual([]);
		await elapse(50 * 60_000 + TICK_MS);
		const abandoned = errorEvents("spool_capture_abandoned");
		expect(abandoned, "given up within the hour, once").toHaveLength(1);
		expect(abandoned[0]?.fields.call_id).toBe(callId);
		expectNoCallerData(logged);
		const settled = spool.attempts;
		await elapse(60 * 60_000);
		expect(spool.attempts, "bounded: no attempt after giving up").toBe(settled);
		expect(errorEvents("spool_capture_abandoned")).toHaveLength(1);
	});

	test("EC-8j: the brain shutting down with a capture still unwritten makes one last try and, when it fails, logs spool_capture_abandoned once", async () => {
		const { spool, callId } = await callEndedWithSpoolDown();
		const before = spool.attempts;
		await (app as BrainApp).close();
		closed = true;
		expect(spool.attempts, "one last try at shutdown").toBeGreaterThan(before);
		const abandoned = errorEvents("spool_capture_abandoned");
		expect(abandoned).toHaveLength(1);
		expect(abandoned[0]?.fields.call_id).toBe(callId);
		expectNoCallerData(logged);
	});
});
