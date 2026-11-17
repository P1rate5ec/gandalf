// Rebuild of task 13c (D-024, D-053).
// OP-8 (R13B-9): caller input that arrives after the transport ended the call (end() called,
// whether it has resolved or not) is screened (card redaction, emergency words) and kept: with
// the database up it is stored and a first emergency raises the urgent task and flag; in spool
// mode the record is written again with the words. Nothing is said to a caller who is gone, so
// no spoken line is pinned. Today `input()` returns as soon as `ending` is set.
//
// OP-9 (13c review, third gap, R13C-4): a spool write that fails at the end of a call does not
// lose the whole call. Ruling recorded for the coordinator: the failure is made visible by a
// LOGGED event, not an owner task (the database is down when the spool is written, so no task
// can be stored; the session's existing convention is one `warn` per event with `event`,
// `call_id` and `error_class`, never caller data): `event: "spool_write_failed"`. end() resolves
// (the transport is done with the call); the capture stays in the session, so a transient
// failure is retried before end() resolves and the next spool opportunity (a late input) writes
// everything captured so far. Today end() rejects, nothing is logged, and the capture is dropped.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import {
	CARD,
	CARD_RUNS,
	expectUrgentOnce,
	NAME,
} from "../../integration/services/w2_13r_support.js";
import { collect, type Harness, openSession, turnsOf } from "./support.js";
import { coreOf, EMERGENCY, FIRST } from "./w2_13b_never_unscreened_support.js";

const CARD_EMERGENCY = `${EMERGENCY} and my card is ${CARD}`;
const EARLIER = "I also need a new fence";

let h: Harness | undefined;
afterEach(async () => {
	h?.outage.goUp();
	await h?.close();
	h = undefined;
});

function speak(harness: Harness, text: string) {
	return collect(harness.session.handleInput({ kind: "speech", text }));
}

function expectNoCard(where: string, value: unknown): void {
	const json = JSON.stringify(value);
	for (const run of CARD_RUNS) expect(json, where).not.toContain(run);
}

async function storedCallerTexts(harness: Harness): Promise<string[]> {
	return (await turnsOf(harness.db, harness.session.callId))
		.filter((t) => t.role === "caller")
		.map((t) => t.text);
}

function callerTextsOf(record: SpoolRecord | undefined): string[] {
	return (record?.turns ?? [])
		.filter((t) => t.role === "caller")
		.map((t) => t.text);
}

describe("OP-8: input after the transport ended is screened and kept", () => {
	test("OP-8a (R13B-9, database up, end() still running): the words are stored card-redacted and the emergency is raised once", async () => {
		h = await openSession({
			is_simulated: false,
			steps: [{ events: say("Okay.") }],
		});
		await collect(h.session.greet());
		await speak(h, FIRST);
		const ending = h.session.end("caller_hangup");
		await speak(h, CARD_EMERGENCY);
		await ending;
		const texts = await storedCallerTexts(h);
		expect(
			texts.filter((t) => t.includes(EMERGENCY)),
			"the late words are stored",
		).toHaveLength(1);
		expectNoCard("stored turns", texts);
		await expectUrgentOnce(h.db, h.session.callId);
	});

	test("OP-8b (R13B-9, database up, end() resolved): the words are stored card-redacted and the emergency is raised once", async () => {
		h = await openSession({
			is_simulated: false,
			steps: [{ events: say("Okay.") }],
		});
		await collect(h.session.greet());
		await speak(h, FIRST);
		await h.session.end("caller_hangup");
		await speak(h, CARD_EMERGENCY);
		const texts = await storedCallerTexts(h);
		expect(
			texts.filter((t) => t.includes(EMERGENCY)),
			"the late words are stored",
		).toHaveLength(1);
		expectNoCard("stored turns", texts);
		await expectUrgentOnce(h.db, h.session.callId);
	});

	test("OP-8c (R13B-9, spool mode, end() resolved): the record is written again with the words, card-redacted and urgent", async () => {
		h = await openSession({ is_simulated: false });
		await collect(h.session.greet());
		h.outage.goDown();
		await speak(h, EARLIER);
		await h.session.end("caller_hangup");
		expect(h.spool.records).toHaveLength(1);
		await speak(h, CARD_EMERGENCY);
		const last = h.spool.records.at(-1);
		expect(last?.spool_id).toBe(h.spool.records[0]?.spool_id);
		const texts = callerTextsOf(last);
		expect(texts).toContain(EARLIER);
		expect(
			texts.filter((t) => t.includes(EMERGENCY)),
			"the late words are in the record",
		).toHaveLength(1);
		expect(last?.urgent).toBe(true);
		expectNoCard("spool records", h.spool.records);
	});
});

describe("OP-9: a spool write that fails at the end of a call does not lose the call", () => {
	/** Spool mode with a name and words captured; returns the warn log. */
	async function spooledCall(): Promise<{
		harness: Harness;
		warns: Record<string, unknown>[];
	}> {
		const warns: Record<string, unknown>[] = [];
		const harness = await openSession({
			is_simulated: false,
			logger: { warn: (fields) => warns.push(fields) },
		});
		await collect(harness.session.greet());
		harness.outage.goDown();
		await speak(harness, EARLIER);
		await speak(harness, `my name is ${NAME}`);
		// The path ran: in spool mode, nothing written yet.
		expect(coreOf(harness).mode).toBe("spool");
		expect(harness.spool.records).toHaveLength(0);
		return { harness, warns };
	}

	/** The spool's appends fail `times` times (nothing lands), then work. */
	function failAppends(harness: Harness, times: number): { failed: number } {
		const state = { failed: 0 };
		const realAppend = harness.spool.append.bind(harness.spool);
		harness.spool.append = async (record: SpoolRecord) => {
			if (state.failed < times) {
				state.failed++;
				throw new Error("ENOSPC: no space left on device");
			}
			await realAppend(record);
		};
		return state;
	}

	test("OP-9a (R13C-4): the write fails at the end; a later emergency is kept with everything said before", async () => {
		const { harness } = await spooledCall();
		h = harness;
		const failing = failAppends(h, 1);
		await h.session.end("caller_hangup").catch(() => undefined);
		expect(failing.failed).toBe(1);
		await speak(h, EMERGENCY);
		const last = h.spool.records.at(-1);
		const texts = callerTextsOf(last);
		expect(texts, "the words said before the failed write").toContain(EARLIER);
		expect(texts, "the emergency said after it").toContain(EMERGENCY);
		expect(last?.captured.name).toBe(NAME);
		expect(last?.urgent).toBe(true);
	});

	test("OP-9b (R13C-4): one failed write at the end is retried: by the time end() resolves the call is in the spool", async () => {
		const { harness } = await spooledCall();
		h = harness;
		const failing = failAppends(h, 1);
		const outcome = await h.session.end("caller_hangup").then(
			() => "resolved",
			() => "rejected",
		);
		expect(failing.failed).toBe(1);
		expect(
			h.spool.records.length,
			"the call reached the spool",
		).toBeGreaterThan(0);
		expect(callerTextsOf(h.spool.records.at(-1))).toContain(EARLIER);
		expect(outcome).toBe("resolved");
	});

	test("OP-9c (R13C-4): a write that keeps failing ends the call (end() resolves) with a logged spool_write_failed event: call id and error class, no caller data", async () => {
		const { harness, warns } = await spooledCall();
		h = harness;
		failAppends(h, Number.POSITIVE_INFINITY);
		const outcome = await h.session.end("caller_hangup").then(
			() => "resolved",
			() => "rejected",
		);
		const events = warns.filter((w) => w.event === "spool_write_failed");
		expect(events.length, "the failure is logged").toBeGreaterThan(0);
		for (const event of events) {
			expect(event.call_id).toBe(h.session.callId);
			expect(event.error_class).toBe("Error");
			const json = JSON.stringify(event);
			for (const value of [NAME, "Zorbo", EARLIER, "ENOSPC"])
				expect(json).not.toContain(value);
		}
		expect(outcome).toBe("resolved");
	});
});
