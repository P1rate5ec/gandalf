// Task 13b Part O (fix round 1, review Important 3; older than this task): a card number split
// across the turn whose storing meets an outage and the next turn. The cross-turn card check
// compares against the caller's actual previous turn whatever happened to its storing, so
// neither half is in the spool record's turns, in the transcript rows after replay, or in the
// model's history, and the fallback capture does not take the digits as a phone number. The
// same split with the database up is redacted as today (control). The card is the Visa test
// number, split in two; calls are real (`is_simulated: false`) because replay imports them.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { LINES } from "../../../src/receptionist/lines.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import {
	auditActions,
	collect,
	type Harness,
	openSession,
	said,
	turnsOf,
} from "./support.js";
import { coreOf, SPOOL_TAIL } from "./w2_13b_never_unscreened_support.js";

/** The two halves of the Visa test number (4111 1111 1111 1111); never a real card. */
const FIRST_HALF = "my card is 4111 1111";
const SECOND_HALF = "1111 1111 thanks";
const DIGIT_RUNS = ["4111 1111", "1111 1111", "41111111", "11111111"];

let h: Harness | undefined;
afterEach(async () => {
	h?.outage.goUp();
	await h?.close();
	h = undefined;
});

function speak(harness: Harness, text: string) {
	return collect(harness.session.handleInput({ kind: "speech", text }));
}

function expectNoHalf(where: string, value: unknown): void {
	const json = JSON.stringify(value);
	for (const run of DIGIT_RUNS) expect(json, where).not.toContain(run);
}

/** The model's history as the session holds it (every message it would send). */
function historyOf(harness: Harness): unknown {
	return coreOf(harness).history;
}

describe("a card number split across the outage turn and the next (Task 13b Part O)", () => {
	test("neither half in the spool record, the replayed transcript or the history; not captured as a phone", async () => {
		h = await openSession({ is_simulated: false });
		await collect(h.session.greet());
		h.outage.goDown();
		expect(said(await speak(h, FIRST_HALF))).toEqual(SPOOL_TAIL);
		// The path ran: the outage turn ended in spool mode.
		expect(coreOf(h).mode).toBe("spool");
		await speak(h, SECOND_HALF);
		await h.session.end("caller_hangup");
		expect(h.spool.records).toHaveLength(1);
		const record = h.spool.records[0];
		const callerTurns = (record?.turns ?? []).filter(
			(t) => t.role === "caller",
		);
		expect(callerTurns).toHaveLength(2);
		expect(callerTurns[0]?.text).toContain("my card is");
		expectNoHalf("spool record turns", record?.turns);
		expectNoHalf("history", historyOf(h));
		expect(record?.captured.phone ?? "").not.toMatch(/1111/);
		h.outage.goUp();
		const report = await replaySpool(h.spool, h.services);
		expect(report.failed).toEqual([]);
		expect(report.imported).toBe(1);
		const rows = await turnsOf(h.db, h.session.callId);
		expect(rows.length).toBeGreaterThan(0);
		expectNoHalf("call_turns after replay", rows);
	});

	test("control: the same split with the database up is redacted as today", async () => {
		h = await openSession({
			is_simulated: false,
			steps: [{ events: say("Okay.") }, { events: say("Thank you.") }],
		});
		await collect(h.session.greet());
		expect(said(await speak(h, FIRST_HALF))).toEqual(["Okay."]);
		const reply = said(await speak(h, SECOND_HALF));
		expect(reply).toEqual(["Thank you."]);
		expect(reply).not.toContain(LINES.no_payment_details);
		const stored = (await turnsOf(h.db, h.session.callId)).filter(
			(t) => t.role === "caller",
		);
		expect(stored).toHaveLength(2);
		expect(stored[0]?.text).toContain("my card is");
		expect(stored[1]?.text).toContain("thanks");
		expectNoHalf("call_turns", stored);
		expectNoHalf("history", historyOf(h));
		expect(
			(await auditActions(h)).filter((a) => a === "card_redacted"),
		).toHaveLength(1);
	});
});
