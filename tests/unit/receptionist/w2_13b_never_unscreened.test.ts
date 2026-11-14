// Task 13b Part M (fix round 1), the pending-outage path: a /spoken report that met a database
// outage leaves the outage pending, and the NEXT caller input raises it (call_session.ts input()).
// That input must not be dropped: it is screened first (a first emergency's script is spoken
// before the apology, once per call, and the spooled record is urgent), and it is kept,
// card-redacted, in the spooled record like any other turn. Ordinary words on the same path get
// today's apology and capture.
import { afterEach, describe, expect, test } from "vitest";
import { collect, type Harness, said } from "./support.js";
import {
	CARD_EMERGENCY,
	coreOf,
	EMERGENCY,
	expectAfterScript,
	expectNoCard,
	NAME,
	NUMBER,
	ORDINARY,
	pendingOutage,
	SPOOL_TAIL,
	script,
	scriptAt,
	spooledCallerTexts,
	spooledUrgent,
} from "./w2_13b_never_unscreened_support.js";

let h: Harness | undefined;
afterEach(async () => {
	h?.outage.goUp();
	await h?.close();
	h = undefined;
});

function speak(harness: Harness, text: string) {
	return collect(harness.session.handleInput({ kind: "speech", text }));
}

describe("the input that raises a pending outage is screened and kept (Task 13b Part M)", () => {
	test("an emergency phrase: the script before the apology, once; the record is urgent and keeps the words", async () => {
		h = await pendingOutage();
		const spoken = said(await speak(h, EMERGENCY));
		expect(coreOf(h).mode).toBe("spool");
		expect(scriptAt(h, spoken)).toBe(0);
		expectAfterScript(h, spoken, SPOOL_TAIL[0] ?? "");
		expect(spoken.slice(-2)).toEqual(SPOOL_TAIL);
		expect(h.scripted.requests).toHaveLength(1);
		// First hit only: a later emergency phrase on the call gets no second script.
		const later = said(await speak(h, "the fire is spreading"));
		expect(later).not.toContain(script(h)[0]);
		const summary = await h.session.end("caller_hangup");
		expect(summary.is_urgent).toBe(true);
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.reason).toBe("database_unavailable");
		expect(spooledUrgent(h)).toBe(true);
		expect(spooledCallerTexts(h).filter((t) => t === EMERGENCY)).toHaveLength(
			1,
		);
	});

	test("an emergency phrase with a card number: the record keeps the words, card-redacted", async () => {
		h = await pendingOutage();
		const spoken = said(await speak(h, CARD_EMERGENCY));
		expect(scriptAt(h, spoken)).toBe(0);
		expect(spoken.slice(-2)).toEqual(SPOOL_TAIL);
		await h.session.end("caller_hangup");
		expect(h.spool.records).toHaveLength(1);
		expect(spooledUrgent(h)).toBe(true);
		const kept = spooledCallerTexts(h).filter((t) => t.includes(EMERGENCY));
		expect(kept).toHaveLength(1);
		expectNoCard(h.spool.records[0]);
	});

	test("the keyed emergency number (Part L): the script before the apology; the record is urgent and keeps the entry", async () => {
		h = await pendingOutage();
		const spoken = said(
			await collect(h.session.handleInput({ kind: "dtmf", digits: NUMBER })),
		);
		expect(coreOf(h).mode).toBe("spool");
		expect(scriptAt(h, spoken)).toBe(0);
		expectAfterScript(h, spoken, SPOOL_TAIL[0] ?? "");
		const summary = await h.session.end("caller_hangup");
		expect(summary.is_urgent).toBe(true);
		expect(spooledUrgent(h)).toBe(true);
		expect(spooledCallerTexts(h)).toContain(NUMBER);
	});

	test("control: ordinary words get today's apology and capture, and the call is not urgent", async () => {
		h = await pendingOutage();
		const spoken = said(await speak(h, ORDINARY));
		expect(coreOf(h).mode).toBe("spool");
		expect(spoken).toEqual(SPOOL_TAIL);
		await speak(h, NAME);
		const summary = await h.session.end("caller_hangup");
		expect(summary.is_urgent).toBe(false);
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.captured.name).toBe(NAME);
		expect(spooledUrgent(h)).not.toBe(true);
	});

	test("ordinary words on that input are kept in the record like any other turn", async () => {
		h = await pendingOutage();
		expect(said(await speak(h, ORDINARY))).toEqual(SPOOL_TAIL);
		await h.session.end("caller_hangup");
		expect(h.spool.records).toHaveLength(1);
		expect(spooledCallerTexts(h).filter((t) => t === ORDINARY)).toHaveLength(1);
	});
});
