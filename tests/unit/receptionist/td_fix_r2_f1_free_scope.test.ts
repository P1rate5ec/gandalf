// td-fix round 2, F-1 (independent review 2026-11-30, findings MAJOR 1, MAJOR 2 and MINOR 1).
// Round 1 lets the business's own "Estimate visits are free." be repeated. The review showed the
// grant reaches further than the fact:
// - MAJOR 1: a "free" granted for estimates also carries a noun coordinated with it ("a free
//   estimate and installation", "Estimates are free, plus delivery"), in a business whose
//   delivery has a fee;
// - MAJOR 2: a fact that denies, conditions or narrows "free" ("We do not offer free estimates.",
//   "Estimates are free in the GTA.", "Small repair estimates are free.") grants the plain term,
//   so the condition is dropped (invariant 2: business facts come from data, not the model);
// - MINOR 1: after a blocked sentence, "If you're in danger, call 911." and "Otherwise, call
//   911." are dropped as if they leaned on the blocked one.
//
// Frozen expectations (session level: the fact reaches the ledger only through get_business_info,
// so the grant's internal shape stays the implementer's):
// 1. after the estimates fact is looked up, "free" about the estimate plus any other noun (and,
//    plus, too, included, as well as, with, so will be) is blocked; the plain restatements stay
//    allowed ("Estimates are free.", "We offer free estimates.", "Yes, the estimate visit is free.");
// 2. a negated, conditional or narrower fact grants nothing that a plain sentence could use;
// 3. after a blocked sentence only "If so / If yes / If not / In that case" is dropped.
//
// Mutants from the review this file kills (each was a survivor):
// - M1 (guard `subjects.every` -> `some`): "Delivery and estimates are free." and
//   "Estimates and installation are free." (one granted subject, one not);
// - M3 (no CONDITIONAL refusal in the ledger): the "M3" facts ("over $500", "if you book this
//   week", "for orders of 10 boards or more") would grant the plain term;
// - M4 (no "so is" check): "The visit is free and so is delivery." and "Estimates are free, as
//   is installation.";
// - M5 (no next-word subject): the control "We offer free estimates." (only the next-word subject
//   singularised to "estimate" lets it pass; there is no exact "free estimates" grant).
import { afterEach, describe, expect, test } from "vitest";
import { type ScriptedStep, say } from "../../../src/adapters/llm/scripted.js";
import { SAFE_REPLACEMENT_LINE } from "../../../src/domain/safety/index.js";
import { collect, type Harness, openSession, said, tools } from "./support.js";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

const ESTIMATES_FACT =
	"Estimate visits are free. An estimator comes to the property and measures.";

/** A business whose estimates are free and whose delivery has a $45 fee (F-3's shape). */
function businessWith(estimates: string, delivery?: string) {
	return {
		locale: { default_country: "CA", currency: "CAD" },
		topics: {
			estimates: { answer: estimates },
			delivery: {
				answer:
					delivery ??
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
}

const lookUp = (id: string, topic: string): ScriptedStep =>
	tools({ id, name: "get_business_info", args: { topic } });

/**
 * Turn 1 looks the topic up (the model adds nothing); turn 2 the model says `sentence`. Returns
 * what the caller heard in turn 2.
 */
async function afterLookUp(
	config: unknown,
	topic: string,
	sentence: string,
): Promise<string[]> {
	h = await openSession({
		config,
		steps: [
			lookUp("t1", topic),
			{ events: say("") },
			{ events: say(sentence) },
		],
	});
	await collect(h.session.greet());
	await collect(
		h.session.handleInput({ kind: "speech", text: `Tell me about ${topic}.` }),
	);
	return said(
		await collect(
			h.session.handleInput({
				kind: "speech",
				text: "Anything else I should know?",
			}),
		),
	);
}

describe("F-1 r2 (MAJOR 1): 'free' never carries a noun beyond the granted subject", () => {
	test.each([
		"You get a free estimate and installation.",
		"Free estimates and delivery are included.",
		"Estimates are free, plus delivery.",
		"Estimates are free, and installation too.",
		"Estimates are free and so will be the installation.",
		"We'll do a free estimate and delivery for you.",
		"Free estimate visits, delivery included.",
		"Free estimates, installation included.",
		"Free estimates plus installation.",
		"A free estimate plus delivery.",
		"Estimates are free, delivery too.",
		"The estimate visit is free, and the delivery too.",
		"Estimates are free, as well as delivery.",
		"You get a free estimate as well as delivery.",
		"Estimates are free with delivery.",
		"A free estimate with installation.",
		"Estimates and delivery are both free.",
		// Kill M1: one granted subject and one not, in one "are free".
		"Delivery and estimates are free.",
		"Estimates and installation are free.",
		// Kill M4: the free reaches past the granted subject through "so is" / "as is".
		"The visit is free and so is delivery.",
		"Estimates are free, as is installation.",
	])("blocked after the estimates fact: %s", async (sentence) => {
		const heard = await afterLookUp(
			businessWith(ESTIMATES_FACT),
			"estimates",
			sentence,
		);
		expect(heard, JSON.stringify(heard)).toEqual([SAFE_REPLACEMENT_LINE]);
	});

	test.each([
		"Estimates are free.",
		// Kill M5: passes only through the next-word subject ("free estimates" -> estimate).
		"We offer free estimates.",
		"Yes, the estimate visit is free.",
	])("control, still said after the estimates fact: %s", async (sentence) => {
		const heard = await afterLookUp(
			businessWith(ESTIMATES_FACT),
			"estimates",
			sentence,
		);
		expect(heard).toEqual([sentence]);
	});
});

describe("F-1 r2 (MAJOR 2): a negated fact grants nothing", () => {
	const NEGATED = [
		"We do not offer free estimates.",
		"We no longer offer free estimates.",
		"Free estimates are not available.",
		"There are no free estimates.",
		"Free estimates are no longer offered.",
		"Estimates are not free.",
		"Estimates are never free.",
	];
	const PLAIN = [
		"Estimates are free.",
		"We offer free estimates.",
		"Yes, a free estimate.",
	];
	test.each(
		NEGATED.flatMap((fact) => PLAIN.map((sentence) => [fact, sentence])),
	)("fact %j: %j is blocked", async (fact, sentence) => {
		const heard = await afterLookUp(businessWith(fact), "estimates", sentence);
		expect(heard, JSON.stringify(heard)).toEqual([SAFE_REPLACEMENT_LINE]);
	});
});

describe("F-1 r2 (MAJOR 2): a conditional or scoped fact grants no plain term", () => {
	test.each([
		["Estimates are free in the GTA.", "Estimates are free."],
		["Estimates are free for new customers.", "Estimates are free."],
		["Estimates are free on weekdays.", "Estimates are free."],
		["Estimates are free during the spring promotion.", "Estimates are free."],
		["Estimates are free once you sign.", "Estimates are free."],
		["Estimates are free provided you are in our area.", "Estimates are free."],
		["Estimates are free in the GTA.", "We offer free estimates."],
		["Estimates are free for new customers.", "Yes, a free estimate."],
		// Kill M3: these are refused today only by the CONDITIONAL check.
		["Estimates are free if you book this week.", "Estimates are free."],
		[
			"Free estimates when you order the materials.",
			"We offer free estimates.",
		],
	])("estimates fact %j: %j is blocked", async (fact, sentence) => {
		const heard = await afterLookUp(businessWith(fact), "estimates", sentence);
		expect(heard, JSON.stringify(heard)).toEqual([SAFE_REPLACEMENT_LINE]);
	});

	test.each([
		["Delivery is free for large jobs.", "Delivery is free."],
		["Delivery is free for large jobs.", "We offer free delivery."],
		// Kill M3.
		["Delivery is free on orders over $500.", "Delivery is free."],
		["Delivery is free for orders of 10 boards or more.", "Free delivery."],
	])("delivery fact %j: %j is blocked", async (fact, sentence) => {
		const config = {
			locale: { default_country: "CA", currency: "CAD" },
			topics: { delivery: { answer: fact } },
		};
		const heard = await afterLookUp(config, "delivery", sentence);
		expect(heard, JSON.stringify(heard)).toEqual([SAFE_REPLACEMENT_LINE]);
	});
});

describe("F-1 r2 (MAJOR 2): a narrower subject does not grant the plain term", () => {
	test.each([
		"Estimates are free.",
		"We offer free estimates.",
		"A free estimate for your deck.",
		"Deck estimates are free.",
	])(
		"after 'Small repair estimates are free.': %s is blocked",
		async (sentence) => {
			const heard = await afterLookUp(
				businessWith("Small repair estimates are free."),
				"estimates",
				sentence,
			);
			expect(heard, JSON.stringify(heard)).toEqual([SAFE_REPLACEMENT_LINE]);
		},
	);
});

describe("F-1 r2 (MINOR 1): after a blocked sentence only a true follow-on is dropped", () => {
	const BLOCKED = "We can deliver free of charge.";

	async function oneTurn(text: string): Promise<string[]> {
		h = await openSession({ steps: [{ events: say(text) }] });
		await collect(h.session.greet());
		return said(
			await collect(
				h.session.handleInput({
					kind: "speech",
					text: "Can you deliver the boards?",
				}),
			),
		);
	}

	test.each(["If you're in danger, call 911.", "Otherwise, call 911."])(
		"kept: %s",
		async (sentence) => {
			const heard = await oneTurn(`${BLOCKED} ${sentence}`);
			expect(heard, JSON.stringify(heard)).toEqual([
				SAFE_REPLACEMENT_LINE,
				sentence,
			]);
		},
	);

	test.each([
		"If so, I can set that up for you.",
		"If yes, I'll add it to the order.",
		"If not, the team can call you back.",
		"In that case, I'll note it down.",
	])("dropped: %s", async (sentence) => {
		const heard = await oneTurn(`${BLOCKED} ${sentence}`);
		expect(heard, JSON.stringify(heard)).toEqual([SAFE_REPLACEMENT_LINE]);
	});
});
