// Task 15 round 3 (the final security check's test gaps; the code is correct, these are pins).
//
// EC-18: a spool append that lost its race with the bound and lands LATER counts as written only
// if nothing was captured since (the record's attempt number and the turn count still match).
// - nothing captured since: the late landing holds the whole capture; the call is no longer
//   unwritten (mutation "a late landing never counts" keeps it unwritten for ever);
// - something captured since (late input after the end): the late landing does not hold it; the
//   capture stays unwritten and the keeper's next retry writes a record that holds the late words
//   (mutation "a late landing always counts" marks it written and the late words are lost).
//
// EC-19: on each retry the keeper tries the DATABASE before the spool. With both back at once the
// call is stored through the normal end-of-call path for a spooled call (the spool import) and no
// spool line is written for it (mutation "spool first" writes a line and stores nothing).
//
// Every call here runs with the database down from its start (spool mode, no call row), the
// spool refusing writes during the call, and the injected timer fired only by the test.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { calls, callTurns } from "../../../src/db/schema.js";
import {
	DEFAULT_LATE_INPUT_GRACE_MS,
	EndedCalls,
} from "../../../src/http/brain/ended_calls.js";
import { nextMacrotask } from "../../support/until.js";
import { collect, type Harness } from "./support.js";
import { GatedTimer, settleFiring } from "./w2_15r2_support.js";
import { ControlledSpool, openRound3Session } from "./w2_15r3_support.js";

const NAME_WORDS = "My name is Zorbo Testcaller.";
const LATE_WORDS = "Also the gate code is blue door";
const RETRY_DUE_MS = 30_000;
/** Steps that must not wait on the timer run unfired: a wait would fail by this guard. */
// A hang guard, never an assertion (D-058): raised from 30000 ms on 2026-11-17 after a load-only timeout.
const HANG_GUARD_MS = 300_000;

const unwritten = (harness: Harness): boolean =>
	harness.session.captureUnwritten?.() === true;

let h: Harness | undefined;
let spool: ControlledSpool | undefined;
let timer = new GatedTimer();
afterEach(async () => {
	spool?.release();
	timer.fireAll();
	h?.outage.goUp();
	await h?.close();
	h = undefined;
	spool = undefined;
	timer = new GatedTimer();
});

/** A call spooled from its start: the words are only in memory and in the spool's attempts. */
async function spooledCall(): Promise<{
	harness: Harness;
	spool: ControlledSpool;
}> {
	spool = new ControlledSpool();
	spool.mode = "fail";
	h = await openRound3Session({
		spool,
		io_timer: timer,
		config: { locale: { default_country: "CA" } },
		steps: [{ events: say("Thanks.") }, { events: say("Okay.") }],
	});
	h.outage.goDown();
	await collect(h.session.greet());
	await collect(h.session.handleInput({ kind: "speech", text: NAME_WORDS }));
	return { harness: h, spool };
}

/** The end of the call with its first spool append held (it loses its race with the bound). */
async function endWithAppendHeld(harness: Harness, s: ControlledSpool) {
	s.mode = "hang";
	await settleFiring(harness.session.end("caller_hangup"), timer);
	if (!s.held) throw new Error("precondition: the end's append was not held");
	if (!unwritten(harness))
		throw new Error("precondition: the capture is not unwritten at the end");
}

/** Lets the held append land and waits until its completion has been handled. */
async function landLate(s: ControlledSpool): Promise<void> {
	s.release();
	await s.landed;
	await nextMacrotask();
}

const callerTexts = (records: ControlledSpool["records"]) =>
	records
		.flatMap((r) => r.turns.filter((t) => t.role === "caller"))
		.map((t) => t.text);

function keeperFor(harness: Harness, now: () => number): EndedCalls {
	const k = new EndedCalls({
		now,
		grace_ms: DEFAULT_LATE_INPUT_GRACE_MS,
		io_timer: timer,
	});
	k.add("00000000-0000-4000-8000-000000000001", harness.session, now(), true);
	return k;
}

describe("EC-18: a late landing counts as written only if nothing was captured since", () => {
	test(
		"EC-18a (regression pin): nothing captured since: the late landing holds the capture, the call is written",
		async () => {
			const { harness, spool: s } = await spooledCall();
			await endWithAppendHeld(harness, s);
			await landLate(s);
			expect(callerTexts(s.records)).toContain(NAME_WORDS);
			expect(
				unwritten(harness),
				"the late landing counts: nothing is left to write",
			).toBe(false);
		},
		HANG_GUARD_MS,
	);

	test(
		"EC-18b (regression pin): late input captured since: the late landing does not count; the keeper's retry writes the late words",
		async () => {
			const { harness, spool: s } = await spooledCall();
			await endWithAppendHeld(harness, s);
			// Late input after the end: kept in memory; its own spool writes are refused.
			await settleFiring(
				collect(
					harness.session.handleInput({ kind: "speech", text: LATE_WORDS }),
				),
				timer,
			);
			await landLate(s);
			expect(
				callerTexts(s.records),
				"precondition: the late landing holds the words before the late input only",
			).not.toContain(LATE_WORDS);
			expect(
				unwritten(harness),
				"the late landing does not hold the late words: still unwritten",
			).toBe(true);
			let now = Date.UTC(2030, 0, 7, 15);
			const k = keeperFor(harness, () => now);
			s.mode = "ok";
			now += RETRY_DUE_MS;
			// No timer is fired: a try that lands needs none.
			await k.tick();
			expect(unwritten(harness)).toBe(false);
			const last = s.records.at(-1);
			expect(
				last === undefined ? [] : callerTexts([last]),
				"the record written by the retry holds the late words",
			).toContain(LATE_WORDS);
		},
		HANG_GUARD_MS,
	);
});

describe("EC-19: the keeper tries the database before the spool", () => {
	test(
		"EC-19 (regression pin): database and spool back at once: stored through the end-of-call path, no spool line written",
		async () => {
			const { harness, spool: s } = await spooledCall();
			await settleFiring(harness.session.end("caller_hangup"), timer);
			if (!unwritten(harness))
				throw new Error(
					"precondition: the capture is not unwritten at the end",
				);
			expect(s.records, "precondition: nothing reached the spool").toEqual([]);
			let now = Date.UTC(2030, 0, 7, 15);
			const k = keeperFor(harness, () => now);
			harness.outage.goUp();
			s.mode = "ok";
			now += RETRY_DUE_MS;
			// No timer is fired: a try that lands needs none.
			await k.tick();
			expect(unwritten(harness)).toBe(false);
			expect(s.records, "no spool line for a call the database took").toEqual(
				[],
			);
			const rows = await harness.db
				.select()
				.from(calls)
				.where(eq(calls.providerCallId, "call-1"));
			expect(rows, "one call row, from the spool import").toHaveLength(1);
			const texts = (
				await harness.db
					.select()
					.from(callTurns)
					.where(eq(callTurns.callId, (rows[0] as { id: string }).id))
			)
				.filter((t) => t.role === "caller")
				.map((t) => t.text);
			expect(texts).toContain(NAME_WORDS);
		},
		HANG_GUARD_MS,
	);
});
