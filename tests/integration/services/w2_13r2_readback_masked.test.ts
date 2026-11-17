// OP-13 (review OR-2): when a card number is recognised across two caller turns, every
// assistant line spoken since the earlier caller turn is masked in every mode: the stored rows,
// the spool record, the in-memory transcript and the history the model is sent on its next
// round. Adopted from the reviewer's probe or_normal_readback.test.ts (normal mode: the model
// repeats the first half back; today only the caller turns are redacted).
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { coreOf } from "../../unit/receptionist/confirmation_flow_support.js";
import {
	collect,
	type Harness,
	openSession,
	turnsOf,
} from "../../unit/receptionist/support.js";
import { FileMirror, linesOf, spoolDir } from "./w2_13r_support.js";
import {
	cardDigitsIn,
	cardDigitsInDatabase,
	FIRST_GROUP,
	ONES,
	speak,
} from "./w2_13r2_support.js";

const READ_BACK = () => `Okay, ${FIRST_GROUP} ${ONES}. Go on.`;
const FIRST_HALF = () => `my number is ${FIRST_GROUP} ${ONES}`;
const SECOND_HALF = `${ONES} ${ONES}`;

let h: Harness | undefined;
let tmp: ReturnType<typeof spoolDir> | undefined;
afterEach(async () => {
	h?.outage.goUp();
	await h?.close();
	h = undefined;
	tmp?.remove();
	tmp = undefined;
});

/** The model's read-back was spoken and kept (the path ran). */
function expectReadBackSpoken(x: Harness): void {
	expect(
		coreOf(x).transcript.some(
			(t) => t.role === "assistant" && t.text.startsWith("Okay,"),
		),
		"the model's read-back is in the transcript (precondition)",
	).toBe(true);
}

describe("OP-13 (OR-2): a read-back of half a split card is masked everywhere", () => {
	test("OP-13a database up: the stored row, the in-memory transcript and the model's next request hold no card digits", async () => {
		h = await openSession({
			is_simulated: false,
			steps: [{ events: say(READ_BACK()) }, { events: say("Thanks.") }],
		});
		await collect(h.session.greet());
		await speak(h, FIRST_HALF());
		await speak(h, SECOND_HALF);
		expectReadBackSpoken(h);
		expect(h.scripted.requests).toHaveLength(2);
		expect(
			cardDigitsIn("model request 2", h.scripted.requests[1]?.messages),
		).toEqual([]);
		expect(cardDigitsIn("history", coreOf(h).history.snapshot())).toEqual([]);
		expect(cardDigitsIn("transcript", coreOf(h).transcript)).toEqual([]);
		expect(
			cardDigitsIn("call_turns", await turnsOf(h.db, h.session.callId)),
		).toEqual([]);
		await h.session.end("caller_hangup");
		expect(await cardDigitsInDatabase(h.db)).toEqual([]);
	});

	test("OP-13b across the outage boundary: the spool record, the in-memory transcript and history, and every row after replay hold no card digits", async () => {
		h = await openSession({
			is_simulated: false,
			steps: [{ events: say(READ_BACK()) }],
		});
		await collect(h.session.greet());
		await speak(h, FIRST_HALF());
		expectReadBackSpoken(h);
		h.outage.goDown();
		await speak(h, SECOND_HALF);
		await h.session.end("caller_hangup");
		expect(h.spool.records.length, "a record was written").toBeGreaterThan(0);
		expect(cardDigitsIn("spool records", h.spool.records)).toEqual([]);
		expect(cardDigitsIn("transcript", coreOf(h).transcript)).toEqual([]);
		expect(cardDigitsIn("history", coreOf(h).history.snapshot())).toEqual([]);
		h.outage.goUp();
		tmp = spoolDir("w2-13r2-op13-");
		const mirror = new FileMirror(h, tmp.dir);
		await mirror.sync();
		const report = await replaySpool(mirror.spool, h.services);
		expect(report.failed).toEqual([]);
		expect(await cardDigitsInDatabase(h.db)).toEqual([]);
		expect(cardDigitsIn("spool file", linesOf(tmp.file))).toEqual([]);
	});
});
