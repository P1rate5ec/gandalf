// OP-12 (review OR-1) and OP-18 (the mutation "the withdrawal keeps the phone"): a number taken
// from twelve card digits at the fallback's bounded close, then withdrawn when the caller says
// the last group and the card is recognised across turns, never reaches any store from any
// attempt. Driven through the fallback's bounded close exactly as the reviewer's probes
// (or_card_bounded.test.ts, or_card_bounded2.test.ts) drive it.
import { afterEach, describe, expect, test } from "vitest";
import { FallbackConversation } from "../../../src/receptionist/fallback_mode.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import {
	collect,
	type Harness,
	openSession,
} from "../../unit/receptionist/support.js";
import { FileMirror, linesOf, spoolDir } from "./w2_13r_support.js";
import {
	cardDigitsIn,
	cardDigitsInDatabase,
	FIRST_GROUP,
	ONES,
	speak,
} from "./w2_13r2_support.js";

const CARD_TWELVE = [FIRST_GROUP, ONES, ONES].join(" ");

let h: Harness | undefined;
let tmp: ReturnType<typeof spoolDir> | undefined;
afterEach(async () => {
	h?.outage.goUp();
	await h?.close();
	h = undefined;
	tmp?.remove();
	tmp = undefined;
});

/** Spool mode: the bounded close takes the twelve digits, then the last group comes. */
async function spooledBoundedClose(withName: boolean): Promise<Harness> {
	const x = await openSession({ is_simulated: false });
	x.outage.goDown();
	await collect(x.session.greet());
	if (withName) {
		await speak(x, "my name is Zorbo Testcaller");
		await speak(x, "no");
		for (let i = 0; i < 5; i++) await speak(x, "hmm let me think");
	} else
		for (let i = 0; i < 7; i++)
			await collect(x.session.handleInput({ kind: "silence" }));
	await speak(x, CARD_TWELVE);
	await speak(x, ONES);
	await x.session.end("caller_hangup");
	return x;
}

describe("OP-12 (OR-1): a number withdrawn as part of a card reaches no store", () => {
	test("OP-12a database up (model fallback): the phone saved at the bounded close is removed when the card is recognised", async () => {
		h = await openSession({
			is_simulated: false,
			steps: [{ error: "unavailable" }, { error: "unavailable" }],
		});
		await collect(h.session.greet());
		await speak(h, "I need a roofer");
		await speak(h, "my name is Zorbo Testcaller");
		await speak(h, "no");
		for (let i = 0; i < 5; i++) await speak(h, "hmm let me think");
		await speak(h, CARD_TWELVE);
		// The bounded close saved the twelve digits as the callback number (the path ran).
		expect(
			(await cardDigitsInDatabase(h.db)).some((f) => f.startsWith("contacts")),
			"the bounded close saved the digits as the phone (precondition)",
		).toBe(true);
		await speak(h, ONES);
		await h.session.end("caller_hangup");
		expect(await cardDigitsInDatabase(h.db)).toEqual([]);
	});

	for (const withName of [true, false])
		test(`OP-12b spool mode (${withName ? "a name taken" : "no name taken"}): after the FIRST replay no line of the spool file and no row holds the withdrawn digits; no later replay saves them`, async () => {
			h = await spooledBoundedClose(withName);
			// The withdrawal happened after a record holding the digits was written (the path ran).
			expect(
				cardDigitsIn("records", h.spool.records).length,
				"an attempt written at the bounded close held the digits (precondition)",
			).toBeGreaterThan(0);
			h.outage.goUp();
			tmp = spoolDir("w2-13r2-op12-");
			const mirror = new FileMirror(h, tmp.dir);
			await mirror.sync();
			const first = await replaySpool(mirror.spool, h.services);
			expect(first.failed).toEqual([]);
			expect(cardDigitsIn("spool file", linesOf(tmp.file))).toEqual([]);
			expect(await cardDigitsInDatabase(h.db)).toEqual([]);
			for (let run = 0; run < 2; run++) {
				await replaySpool(mirror.spool, h.services);
				expect(await cardDigitsInDatabase(h.db)).toEqual([]);
				expect(cardDigitsIn("spool file", linesOf(tmp.file))).toEqual([]);
			}
		});
});

describe("OP-18 mutation pin (the withdrawal keeping the phone)", () => {
	test("OP-18a regression pin: a number taken at the bounded close is dropped from the capture by withdrawReadBack", () => {
		const machine = new FallbackConversation({
			caller_id: null,
			default_country: "CA",
		});
		machine.start("sorry");
		for (let i = 0; i < 7; i++) machine.handle({ kind: "silence" });
		const step = machine.handle({ kind: "speech", text: CARD_TWELVE });
		expect(step.done, "the eighth answer reached the bounded close").toBe(true);
		const taken = machine.captured();
		expect(
			cardDigitsIn("captured", taken).length,
			"the bounded close took the digits (precondition)",
		).toBeGreaterThan(0);
		machine.withdrawReadBack();
		const after = machine.captured();
		expect(after.phone_e164).toBeUndefined();
		expect(after.phone_raw).toBeUndefined();
		expect(cardDigitsIn("captured", after)).toEqual([]);
	});
});
