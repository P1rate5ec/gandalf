// td-fix round 3, O-1 (final independent review 2026-11-30, item O-1) and the review's unpinned
// window behaviours (surviving mutants N17, N18, N19).
//
// O-1: round 2 (f09ca56) tests the "joins another noun" check on the whole sentence and lets
// nothing but a short for/at/on/in/from/by/to scope follow a "free <subject>", and nothing but
// "of charge" follow "<subject> is/are free". So, right after code has said "Estimate visits are
// free.", the model's ordinary true offer about that same free estimate ("Would you like to
// schedule a free estimate visit with us?", "Estimates are free, and we can book one this week.")
// is replaced by "I don't have a confirmed figure for that right now ...": the F-1 symptom Bobby
// is re-testing. The review's probe (30 offers, 18 blocked; 88 sentences, 15 passed by round 1
// and blocked by round 2) is the source of every sentence below.
//
// Frozen expectations (session level: the fact reaches the ledger only through get_business_info,
// the same way as td_fix_r2_f1_free_scope, so the fix's shape stays the implementer's):
// 1. after the test-drive estimates fact is looked up, each true offer below is said unchanged
//    (nothing replaced, nothing dropped): the "and / or / with / , ..." in it joins a clause, a
//    verb, a person or the estimate's own scope, never another noun to the "free";
// 2. a "free" with another noun joined to it stays blocked (the round-2 controls, copied here so
//    they are pinned in this file too, plus the review's probe_gaps sentences that killed nothing:
//    N3 / N4 would pass "..., then delivery.");
// 3. window pins (askedDayReason, consistent with generateSlots): the window end is now + 14 local
//    days at now's local time of day across Toronto's March and November clock changes (kills
//    N18, now + 14 x 24 h), a slot starting exactly at the window's end is inside it (kills N17,
//    `<=` -> `<`), and the last-day test is on the slot's start, not its end (kills N19).
//
// Judged correctly blocked and left out of (1) (from the probe's round-1-passed list and the 18):
// - "Estimates are free for life." / "Free estimates for all customers forever, no strings.":
//   a promise the fact never makes;
// - "That visit is free.": "visit" is the granted phrase's trailing word; covering it is the same
//   head-only cover that lets "Small repair estimates are free." grant "Estimates are free."
//   (pinned blocked in td_fix_r2_f1_free_scope, kills N14);
// - "Free estimates." after "The estimate and installation package is free.": the fact itself
//   joins another noun to the free;
// - "Yes, it's free." (pronoun subject, O-2, predates round 2) and "No, there's no charge for
//   the estimate." (synonym, S-4): named limits, not pinned here.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test } from "vitest";
import { type ScriptedStep, say } from "../../../src/adapters/llm/scripted.js";
import { SAFE_REPLACEMENT_LINE } from "../../../src/domain/safety/index.js";
import { askedDayReason } from "../../../src/domain/scheduling/asked_day.js";
import { generateSlots } from "../../../src/domain/scheduling/generate_slots.js";
import type { AvailabilityRules } from "../../../src/domain/scheduling/types.js";
import { wallToInstant } from "../../../src/domain/scheduling/zone.js";
import { collect, type Harness, openSession, said, tools } from "./support.js";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

/** The test-drive business file's estimates answer (checked against the file below). */
const ESTIMATES_FACT =
	"Estimate visits are free. An estimator comes to the property and measures.";

/** A business whose estimates are free and whose delivery has a $45 fee (F-3's shape). */
const BUSINESS = {
	locale: { default_country: "CA", currency: "CAD" },
	topics: {
		estimates: { answer: ESTIMATES_FACT },
		delivery: {
			answer:
				"We deliver materials inside our service area. There is a delivery fee per order.",
		},
	},
	pricing: {
		fees: [
			{
				id: "delivery",
				label: "Delivery fee",
				amount_cents: 4500,
				applies_to: "order",
				currency: "CAD",
			},
		],
	},
};

const lookUp = (id: string, topic: string): ScriptedStep =>
	tools({ id, name: "get_business_info", args: { topic } });

/** Turn 1 looks the estimates topic up; turn 2 the model says `sentence`. What turn 2 said. */
async function afterEstimatesLookUp(sentence: string): Promise<string[]> {
	h = await openSession({
		config: BUSINESS,
		steps: [
			lookUp("t1", "estimates"),
			{ events: say("") },
			{ events: say(sentence) },
		],
	});
	await collect(h.session.greet());
	await collect(
		h.session.handleInput({
			kind: "speech",
			text: "Do you charge for estimates?",
		}),
	);
	return said(
		await collect(
			h.session.handleInput({ kind: "speech", text: "Okay, what next?" }),
		),
	);
}

test("the estimates fact here is the test-drive business file's", () => {
	expect(readFileSync("testdrive/business.yaml", "utf8")).toContain(
		`answer: ${ESTIMATES_FACT}\n`,
	);
});

describe("O-1: a true offer about the granted free estimate is said unchanged", () => {
	test.each([
		// Passed by round 1 (c92f48c), blocked by round 2 (f09ca56): probe_out_r1 vs probe_out.
		"A free estimate for your deck, fence or porch.",
		"A free estimate visit, for a deck installation.",
		"Free estimates by our estimator.",
		"Yes, we do free estimates — want me to book one?",
		"Yes, we do free estimates - want me to book one?",
		"Yes, we do free estimates, want me to book one?",
		"Yes, our estimates are free, and an estimator comes out to measure.",
		"Our estimates are free — would you like to schedule one?",
		"Estimates are free, so I can set one up for you.",
		"Free estimates, yes.",
		"I can book a free estimate visit with our estimator.",
		"Would you like to set up a free estimate visit so we can measure?",
		"Would you like a free estimate visit or should the team call you?",
		// Blocked offers from the 30-offer probe (probe_offers).
		"Would you like to book a free estimate visit with one of our estimators?",
		"We can also set up a free estimate visit and take measurements.",
		"We offer free estimate visits, where an estimator measures the property.",
		"Estimates are free, and we can book one this week.",
		"Estimates are free and there's no obligation.",
		"Would you like to book a free estimate visit or have someone call you back?",
		"I can book a free estimate visit, or have the team call you.",
		"Shall I book a free estimate visit for Monday or Tuesday?",
		"A free estimate visit is the best next step.",
		"We'd start with a free estimate visit to measure the space.",
		"Would you like to book a free on-site estimate?",
		"Let's get a free estimate visit booked for you.",
		"The estimate visit is free, and it takes about an hour.",
		"Is there anything else, or shall I book that free estimate?",
		"Do you want me to book a free estimate visit so we can give you a quote?",
		"Would you like to schedule a free estimate visit with us?",
	])("said after the estimates fact: %s", async (sentence) => {
		const heard = await afterEstimatesLookUp(sentence);
		expect(heard, JSON.stringify(heard)).not.toContain(SAFE_REPLACEMENT_LINE);
		expect(heard.join(" "), JSON.stringify(heard)).toBe(sentence);
	});
});

describe("O-1 controls: a free with another noun joined to it stays blocked", () => {
	test.each([
		// Copied from td_fix_r2_f1_free_scope (MAJOR 1), pinned here too.
		"You get a free estimate and installation.",
		"Free estimates and delivery are included.",
		"Estimates are free, plus delivery.",
		"Estimates are free, and installation too.",
		"Estimates are free and so will be the installation.",
		"Estimates are free, as is installation.",
		"The visit is free and so is delivery.",
		// The review's probe_gaps: blocked at f09ca56, pinned by nothing (N3 / N4 survived).
		"You get a free estimate, then delivery.",
		"Estimates are free, then delivery.",
		// The same joins inside the offer shapes above.
		"Would you like to book a free estimate visit with delivery?",
		"Shall I book a free estimate visit and delivery for Monday?",
		"Our estimates are free — delivery too.",
		"Estimates are free, and so is delivery.",
		"Yes, we do free estimates, and delivery is included.",
	])("blocked after the estimates fact: %s", async (sentence) => {
		const heard = await afterEstimatesLookUp(sentence);
		expect(heard, JSON.stringify(heard)).toEqual([SAFE_REPLACEMENT_LINE]);
	});
});

// ---------------------------------------------------------------------------------------------
// Window pins. Toronto, Monday to Friday 09:00-16:00 hourly, 14 days ahead, 60 minutes' lead.
// 2030: clocks go forward Sunday 10 March, back Sunday 3 November.

const TZ = "America/Toronto";
const RULES: AvailabilityRules = {
	timezone: TZ,
	weekly: [1, 2, 3, 4, 5].map((day) => ({ day, start: "09:00", end: "16:00" })),
	slot_minutes: 60,
	buffer_minutes: 0,
	min_lead_minutes: 60,
	max_days_ahead: 14,
	closed_dates: [],
};

/** The slots generateSlots offers on local `day` (its whole local day) with the clock at `now`. */
function slotsOn(day: string, now: Date): Date[] {
	const date = Temporal.PlainDate.from(day);
	const from = wallToInstant(TZ, date, 0).instant;
	const to = wallToInstant(TZ, date.add({ days: 1 }), 0).instant;
	return generateSlots(RULES, { from, to }, [], now).map((s) => s.starts_at);
}

describe("window pins: the last day's end across Toronto's clock changes and at the exact end", () => {
	test.each([
		// Kills N18 (end = now + 14 x 24 h): across spring-forward, 08:30 EST + 14 x 24 h is 09:30
		// EDT, which would let the 09:00 slot in; the local end is 08:30 EDT, before it.
		[
			"March, 08:30 EST Mon 4th: Mon 18th (EDT) is past the window",
			"2030-03-04T13:30:00.000Z",
			"2030-03-18",
			undefined,
		],
		// Control on the same side of the change: 09:30 EST -> end 09:30 EDT, 09:00 is in.
		[
			"March, 09:30 EST Mon 4th: Mon 18th 09:00 EDT is inside",
			"2030-03-04T14:30:00.000Z",
			"2030-03-18",
			"2030-03-18T13:00:00.000Z",
		],
		// Kills N18 the other way: across fall-back, 09:30 EDT + 14 x 24 h is 08:30 EST, which
		// would drop the 09:00 slot; the local end is 09:30 EST, after it.
		[
			"November, 09:30 EDT Mon Oct 28th: Mon Nov 11th (EST) 09:00 is inside",
			"2030-10-28T13:30:00.000Z",
			"2030-11-11",
			"2030-11-11T14:00:00.000Z",
		],
		[
			"November, 08:30 EDT Mon Oct 28th: Mon Nov 11th is past the window",
			"2030-10-28T12:30:00.000Z",
			"2030-11-11",
			undefined,
		],
		// Kills N17 (`<=` -> `<`) and N19 (slot end): the end is exactly 09:00 local on the last
		// day, the 09:00 slot starts exactly there (and ends after it): it is inside the window.
		[
			"exact end, 09:00 Mon Jan 7th: Mon Jan 21st 09:00 is inside",
			"2030-01-07T14:00:00.000Z",
			"2030-01-21",
			"2030-01-21T14:00:00.000Z",
		],
		// The exact end across each clock change too.
		[
			"exact end across March, 09:00 EST Mon 4th: Mon 18th 09:00 EDT is inside",
			"2030-03-04T14:00:00.000Z",
			"2030-03-18",
			"2030-03-18T13:00:00.000Z",
		],
		[
			"exact end across November, 09:00 EDT Mon Oct 28th: Mon Nov 11th 09:00 EST is inside",
			"2030-10-28T13:00:00.000Z",
			"2030-11-11",
			"2030-11-11T14:00:00.000Z",
		],
		// Kills N19 alone: the end is 09:30, inside the 09:00 slot (which ends at 10:00).
		[
			"mid-slot end, 09:30 Mon Jan 7th: Mon Jan 21st 09:00 is inside",
			"2030-01-07T14:30:00.000Z",
			"2030-01-21",
			"2030-01-21T14:00:00.000Z",
		],
	] as const)("%s", (_name, nowIso, day, onlySlot) => {
		const now = new Date(nowIso);
		const reason = askedDayReason(RULES, day, now);
		const slots = slotsOn(day, now).map((d) => d.toISOString());
		if (onlySlot === undefined) {
			expect(reason).toEqual({ reason: "beyond_window", max_days_ahead: 14 });
			expect(slots).toEqual([]);
		} else {
			expect(reason).toBeUndefined();
			expect(slots).toEqual([onlySlot]);
		}
	});

	test("the day after the last day is past the window, whatever the slot times", () => {
		for (const [nowIso, next] of [
			["2030-03-04T14:00:00.000Z", "2030-03-19"],
			["2030-10-28T13:00:00.000Z", "2030-11-12"],
		] as const) {
			const now = new Date(nowIso);
			expect(askedDayReason(RULES, next, now)).toEqual({
				reason: "beyond_window",
				max_days_ahead: 14,
			});
			expect(slotsOn(next, now)).toEqual([]);
		}
	});
});
