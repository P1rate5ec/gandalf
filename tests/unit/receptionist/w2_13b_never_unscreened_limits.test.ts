// Task 13b Part M (fix round 1), a per-call limit reached at the START of an input
// (input_handlers.ts handleCallerInput: limits.max_turns or limits.max_call_minutes). That input
// is not dropped: it is screened first (a first emergency's script is spoken before the closing
// line, and the call is marked urgent: the urgent task and flag with the database up, `urgent`
// on the spooled record with it down) and stored, card-redacted, like any other turn. Ordinary
// words on the same path get today's polite close.
import { afterEach, describe, expect, test } from "vitest";
import { LINES } from "../../../src/receptionist/lines.js";
import { PRIORITY_HIGH } from "../../../src/services/intake.js";
import { actions, auditOf, collect, type Harness, said } from "./support.js";
import {
	CARD_EMERGENCY,
	coreOf,
	EMERGENCY,
	emergencyAudits,
	expectAfterScript,
	expectNoCard,
	expectUrgentInDatabase,
	FIRST,
	NUMBER,
	normalStart,
	ORDINARY,
	scriptAt,
	spooledCallerTexts,
	spooledUrgent,
	storedCallerTexts,
	urgentTasks,
} from "./w2_13b_never_unscreened_support.js";

let h: Harness | undefined;
afterEach(async () => {
	h?.outage.goUp();
	await h?.close();
	h = undefined;
});

/** max_turns 1: the greeting and one input; the next input meets the limit at its start. */
async function atTurnLimit(): Promise<Harness> {
	const { h: harness } = await normalStart({
		config: { limits: { max_turns: 1 } },
	});
	expect(coreOf(harness).callerInputs).toBe(1);
	return harness;
}

/** max_call_minutes 1, and a minute and a second passes after the first input. */
async function atMinuteLimit(): Promise<Harness> {
	const { h: harness } = await normalStart({
		config: { limits: { max_call_minutes: 1 } },
	});
	harness.services.clock.advance(61_000);
	expect(coreOf(harness).elapsedCallMs()).toBeGreaterThanOrEqual(60_000);
	return harness;
}

function speak(harness: Harness, text: string) {
	return collect(harness.session.handleInput({ kind: "speech", text }));
}

/** The path ran: the limit closed the call (limit_reached turns_or_duration, a hangup). */
async function expectLimitClose(
	harness: Harness,
	events: Awaited<ReturnType<typeof collect>>,
): Promise<void> {
	expect(said(events).at(-1)).toBe(LINES.limit_close);
	expect(actions(events)).toContain("hangup");
	const limits = (await auditOf(harness.db)).filter(
		(a) => a.action === "limit_reached",
	);
	expect(limits).toHaveLength(1);
	expect(limits[0]?.data).toMatchObject({ limit: "turns_or_duration" });
}

describe("an input that meets a per-call limit at its start is screened and kept (Task 13b Part M)", () => {
	test.each([
		["max_turns", atTurnLimit],
		["max_call_minutes", atMinuteLimit],
	])(
		"%s: an emergency phrase gets the script before the closing line; the call is urgent; the words are stored",
		async (_limit, open) => {
			h = await open();
			const events = await speak(h, EMERGENCY);
			const spoken = said(events);
			expectAfterScript(h, spoken, LINES.limit_close);
			await expectLimitClose(h, events);
			expect(h.scripted.requests).toHaveLength(1);
			await expectUrgentInDatabase(h);
			expect((await urgentTasks(h))[0]?.priority).toBe(PRIORITY_HIGH);
			expect(await storedCallerTexts(h)).toEqual([FIRST, EMERGENCY]);
			const summary = await h.session.end("caller_hangup");
			expect(summary.is_urgent).toBe(true);
			expect(summary.end_reason).toBe("limit_reached");
		},
	);

	test("an emergency phrase with a card number: stored card-redacted", async () => {
		h = await atTurnLimit();
		const events = await speak(h, CARD_EMERGENCY);
		expectAfterScript(h, said(events), LINES.limit_close);
		await expectLimitClose(h, events);
		await expectUrgentInDatabase(h);
		const stored = await storedCallerTexts(h);
		expect(stored).toHaveLength(2);
		expect(stored[1]).toContain(EMERGENCY);
		expectNoCard(stored);
	});

	test("the keyed emergency number (Part L): the script before the closing line; the call is urgent", async () => {
		h = await atTurnLimit();
		const events = await collect(
			h.session.handleInput({ kind: "dtmf", digits: NUMBER }),
		);
		expectAfterScript(h, said(events), LINES.limit_close);
		await expectLimitClose(h, events);
		await expectUrgentInDatabase(h);
		expect(await storedCallerTexts(h)).toEqual([FIRST, NUMBER]);
	});

	test("with the database down on that input: the script comes first, once, and the spooled record is urgent and keeps the words", async () => {
		h = await atTurnLimit();
		h.outage.goDown();
		const spoken = said(await speak(h, EMERGENCY));
		expect(scriptAt(h, spoken)).toBe(0);
		expect(coreOf(h).mode).toBe("spool");
		const summary = await h.session.end("caller_hangup");
		expect(summary.is_urgent).toBe(true);
		expect(h.spool.records).toHaveLength(1);
		expect(spooledUrgent(h)).toBe(true);
		expect(spooledCallerTexts(h).filter((t) => t === EMERGENCY)).toHaveLength(
			1,
		);
	});

	test.each([
		["max_turns", atTurnLimit],
		["max_call_minutes", atMinuteLimit],
	])(
		"control, %s: ordinary words get today's polite close, and the call is not urgent",
		async (_limit, open) => {
			h = await open();
			const events = await speak(h, ORDINARY);
			expect(said(events)).toEqual([LINES.limit_close]);
			await expectLimitClose(h, events);
			expect(h.scripted.requests).toHaveLength(1);
			expect(await emergencyAudits(h)).toBe(0);
			expect(await urgentTasks(h)).toEqual([]);
			const summary = await h.session.end("caller_hangup");
			expect(summary.is_urgent).toBe(false);
			expect(summary.end_reason).toBe("limit_reached");
		},
	);

	test("ordinary words on that input are stored like any other turn", async () => {
		h = await atTurnLimit();
		const events = await speak(h, ORDINARY);
		await expectLimitClose(h, events);
		expect(await storedCallerTexts(h)).toEqual([FIRST, ORDINARY]);
	});
});
