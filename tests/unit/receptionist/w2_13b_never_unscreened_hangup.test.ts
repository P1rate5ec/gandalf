// Task 13b Part M extended (fix round 1, review Important 2): a late input after the brain hung
// up (`core.hungUp`; call_session.ts input() returns before handling it) is treated like the
// pending-transfer case: screened first, a first emergency marked urgent and its script emitted
// (once per call), the words kept, card-redacted. Ordinary words get today's behaviour: nothing.
// The brain hangs up here through the turn limit (limits.max_turns 1, the next input closes).
import { afterEach, describe, expect, test, vi } from "vitest";
import { LINES } from "../../../src/receptionist/lines.js";
import type * as IntakeModule from "../../../src/services/intake.js";
import { upsertTaskForCall } from "../../../src/services/intake.js";
import { actions, collect, type Harness, said } from "./support.js";
import {
	CARD_EMERGENCY,
	coreOf,
	EMERGENCY,
	emergencyAudits,
	expectNoCard,
	expectUrgentInDatabase,
	normalStart,
	ORDINARY,
	script,
	scriptAt,
	spooledCallerTexts,
	spooledUrgent,
	storedCallerTexts,
	urgentTasks,
} from "./w2_13b_never_unscreened_support.js";

vi.mock("../../../src/services/intake.js", async (importActual) => {
	const actual = await importActual<typeof IntakeModule>();
	return { ...actual, upsertTaskForCall: vi.fn(actual.upsertTaskForCall) };
});

let h: Harness | undefined;
afterEach(async () => {
	vi.mocked(upsertTaskForCall).mockReset();
	h?.outage.goUp();
	await h?.close();
	h = undefined;
});

function speak(harness: Harness, text: string) {
	return collect(harness.session.handleInput({ kind: "speech", text }));
}

/** The brain closed the call for the turn limit and sent its hangup; the transport has not ended it. */
async function hungUpByTheBrain(): Promise<Harness> {
	const { h: harness } = await normalStart({
		config: { limits: { max_turns: 1 } },
	});
	const closing = await speak(harness, "okay then");
	expect(said(closing)).toEqual([LINES.limit_close]);
	expect(actions(closing)).toContain("hangup");
	expect(coreOf(harness).hungUp).toBe(true);
	expect(await emergencyAudits(harness)).toBe(0);
	return harness;
}

describe("a late input after the brain hung up is screened and kept (Task 13b Part M extended)", () => {
	test("an emergency phrase: the script once, the call urgent, the words stored", async () => {
		h = await hungUpByTheBrain();
		const events = await speak(h, EMERGENCY);
		expect(scriptAt(h, said(events))).toBe(0);
		await expectUrgentInDatabase(h);
		expect(await storedCallerTexts(h)).toContain(EMERGENCY);
		// First hit only: another late emergency phrase gets no second script.
		const later = await speak(h, "the fire is spreading");
		expect(said(later)).not.toContain(script(h)[0]);
		expect(await emergencyAudits(h)).toBe(1);
		const summary = await h.session.end("caller_hangup");
		expect(summary.is_urgent).toBe(true);
		expect(summary.end_reason).toBe("limit_reached");
	});

	test("an emergency phrase with a card number: stored card-redacted", async () => {
		h = await hungUpByTheBrain();
		const events = await speak(h, CARD_EMERGENCY);
		expect(scriptAt(h, said(events))).toBe(0);
		await expectUrgentInDatabase(h);
		const stored = await storedCallerTexts(h);
		expect(stored.filter((t) => t.includes(EMERGENCY))).toHaveLength(1);
		expectNoCard(stored);
	});

	test("control: ordinary words get today's behaviour (nothing spoken, no action), nothing urgent", async () => {
		h = await hungUpByTheBrain();
		const events = await speak(h, ORDINARY);
		expect(said(events)).toEqual([]);
		expect(actions(events)).toEqual([]);
		expect(await emergencyAudits(h)).toBe(0);
		expect(await urgentTasks(h)).toEqual([]);
		const summary = await h.session.end("caller_hangup");
		expect(summary.is_urgent).toBe(false);
		expect(summary.end_reason).toBe("limit_reached");
	});
});

// Fix round 2, smaller item 2: after the brain's own hang-up, an outage while marking the call
// urgent is handled quietly too: the script, no apology or name question, the record urgent.
// (An outage already present when the late words are stored is quiet at HEAD; this one begins
// while the urgent mark is written.)

describe("smaller item 2: an outage on a late emergency after the brain hung up is quiet (Task 13b fix round 2)", () => {
	test("the script only, no apology or name question; the spooled record is urgent and keeps the words", async () => {
		h = await hungUpByTheBrain();
		const harness = h;
		// The outage begins as the emergency is recorded (the urgent task is its first write
		// after the late words are stored).
		const actual = vi.mocked(upsertTaskForCall).getMockImplementation();
		if (actual === undefined) throw new Error("no pass-through");
		let outageBegan = false;
		vi.mocked(upsertTaskForCall).mockImplementationOnce(async (...args) => {
			harness.outage.goDown();
			outageBegan = true;
			return actual(...args);
		});
		const events = await speak(h, EMERGENCY);
		expect(outageBegan).toBe(true);
		expect(said(events)).toEqual(script(h));
		expect(said(events)).not.toContain(LINES.spool_apology);
		expect(said(events)).not.toContain(LINES.fallback_ask_name);
		const summary = await h.session.end("caller_hangup");
		expect(summary.is_urgent).toBe(true);
		expect(summary.end_reason).toBe("limit_reached");
		expect(h.spool.records).toHaveLength(1);
		expect(spooledUrgent(h)).toBe(true);
		expect(spooledCallerTexts(h)).toContain(EMERGENCY);
	});
});

describe("pin: an outage already present when the late words are stored is quiet (Task 13b fix round 2)", () => {
	test("the script only; the spooled record is urgent", async () => {
		h = await hungUpByTheBrain();
		h.outage.goDown();
		const events = await speak(h, EMERGENCY);
		expect(said(events)).toEqual(script(h));
		const summary = await h.session.end("caller_hangup");
		expect(summary.is_urgent).toBe(true);
		expect(spooledUrgent(h)).toBe(true);
		expect(spooledCallerTexts(h)).toContain(EMERGENCY);
	});
});
