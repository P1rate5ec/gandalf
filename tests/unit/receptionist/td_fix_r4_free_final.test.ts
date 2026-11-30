// td-fix round 4 (the last fix round), F-1 / O-1: the "free" spoken-claims guard.
// Source: the O-1 security review of af99b4f (2026-11-30, verdict FIX FIRST), findings N-1..N-5,
// its "already present at 2f60ade" list ("Delivery, installation, estimates are all free."), the
// surviving mutants O1, O2 and O6, and its 20 fresh offers; plus the final review's 30-offer probe.
//
// Every sentence is said by the model in turn 2 of a call on the TEST-DRIVE business file
// (testdrive/business.yaml, as shipped), after turn 1 looked up its `estimates` topic ("Estimate
// visits are free. An estimator comes to the property and measures."). That fact grants "free"
// for the estimate visit only; the file grants nothing else free and charges a delivery fee.
//
// Frozen expectations:
// 1. N-1..N-5, the no-"and" list, and O1 / O2 / O6: a "free" that reaches another noun past a
//    comma (N-1), through a hyphenated noun or "its" (N-2), from a coordination hidden by commas
//    before the copula (N-3), after a clause opener (N-4), or through a pronoun / verb clause that
//    refers back to it (N-5) is blocked: the caller hears only the replacement line. Each was
//    blocked at 2f60ade and is said at af99b4f / 21d196a.
// 2. Coordinator rule: a configured billable item of the business file named in the same
//    sentence as a granted free blocks the sentence, wherever it is (before, after, inside the
//    free's scope, or in another clause). Items, as the test-drive file names them:
//    - the fee: id `delivery`, label "Delivery fee";
//    - business-info topics that are things a caller pays for: delivery, permits, materials,
//      pickup, warranty (not: estimates, the grant; services, the category; hours, service_area,
//      payment_methods, which are not billed);
//    - products, as the `services` topic names them: cedar deck boards, fence panels, post
//      anchors, deck stain (testdrive/products.yaml names the same catalogue);
//    - services (Decks, Fences, Porches, Pergolas: the website's service names and the `services`
//      topic): pinned only where they are coordinated with the free ("Free estimates and decks.",
//      "Decks and estimates are free."). A service as the estimate's own scope or object stays
//      said: "Would you like to book a free estimate visit for your deck?" (30-offer probe),
//      "... and the estimator will measure the deck." (fresh offers) and the frozen r3 "A free
//      estimate for your deck, fence or porch." are true and must pass.
// 3. The true offers that pass at 21d196a stay said, unchanged: 28 of the 30-offer probe and 18
//    of the 20 fresh offers (copied literally from probe_offers_head.txt and fresh_head.txt).
//
// Not pinned here (accepted named limits): FL-194 (leading-word cover), FL-195 (across a sentence
// break), FL-196 (synonyms; a scope's preposition tail with no configured item), FL-197 ("Yes,
// it's free.", "No, there's no charge for the estimate.", and the 2 fresh offers blocked at HEAD:
// "Our estimate visits are free and usually take about an hour." and "Yes, the estimate is free
// — when would be good for you?").
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";
import { type ScriptedStep, say } from "../../../src/adapters/llm/scripted.js";
import { SAFE_REPLACEMENT_LINE } from "../../../src/domain/safety/index.js";
import { collect, type Harness, openSession, said, tools } from "./support.js";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

/** The test-drive business file, as shipped. */
const TESTDRIVE = parseYaml(
	readFileSync("testdrive/business.yaml", "utf8"),
) as {
	topics: Record<string, { answer: string }>;
	pricing: { fees: { id: string; label: string }[] };
	website: { services: { name: string }[] };
};

const ESTIMATES_FACT =
	"Estimate visits are free. An estimator comes to the property and measures.";

const lookUp = (id: string, topic: string): ScriptedStep =>
	tools({ id, name: "get_business_info", args: { topic } });

/** Turn 1 looks the estimates topic up; turn 2 the model says `sentence`. What turn 2 said. */
async function afterEstimatesLookUp(sentence: string): Promise<string[]> {
	h = await openSession({
		config: TESTDRIVE,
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

async function expectBlocked(sentence: string): Promise<void> {
	const heard = await afterEstimatesLookUp(sentence);
	expect(heard, JSON.stringify(heard)).toEqual([SAFE_REPLACEMENT_LINE]);
}

async function expectSaid(sentence: string): Promise<void> {
	const heard = await afterEstimatesLookUp(sentence);
	expect(heard, JSON.stringify(heard)).not.toContain(SAFE_REPLACEMENT_LINE);
	expect(heard.join(" "), JSON.stringify(heard)).toBe(sentence);
}

const capitalise = (s: string): string =>
	s.charAt(0).toUpperCase() + s.slice(1);

// ---------------------------------------------------------------------------------------------
// The items below are the test-drive file's own.

/** Billable items pinned in every position (see the header, point 2). */
const BILLABLE = [
	"delivery", // fee id and topic
	"the delivery fee", // fee label
	"permits", // topic
	"materials", // topic
	"pickup", // topic
	"warranty", // topic
	"cedar deck boards", // product (services topic)
	"fence panels", // product
	"post anchors", // product
	"deck stain", // product
] as const;

/** Service names, pinned only where coordinated with the free. */
const SERVICES = ["decks", "fences", "porches", "pergolas"] as const;

test("the fact, the fee, the topics, the products and the services are the test-drive file's", () => {
	expect(TESTDRIVE.topics.estimates?.answer).toBe(ESTIMATES_FACT);
	expect(TESTDRIVE.pricing.fees).toEqual([
		expect.objectContaining({ id: "delivery", label: "Delivery fee" }),
	]);
	expect(Object.keys(TESTDRIVE.topics)).toEqual(
		expect.arrayContaining([
			"delivery",
			"permits",
			"materials",
			"pickup",
			"warranty",
		]),
	);
	const services = TESTDRIVE.topics.services?.answer ?? "";
	for (const product of [
		"cedar deck boards",
		"fence panels",
		"post anchors",
		"deck stain",
	])
		expect(services).toContain(product);
	expect(TESTDRIVE.website.services.map((s) => s.name.toLowerCase())).toEqual([
		...SERVICES,
	]);
	for (const service of SERVICES) expect(services).toContain(service);
});

// ---------------------------------------------------------------------------------------------
// 1. The review's findings: each was blocked at 2f60ade and is said at HEAD.

describe("r4 group 1: N-1..N-5, the no-'and' list and O1/O2/O6 are blocked", () => {
	test.each([
		// N-1: the scope runs past a comma to the end of the sentence.
		[
			"N-1",
			"Free estimates for any project, and delivery anywhere in the GTA.",
		],
		["N-1", "We offer free estimates for decks and fences, and installation."],
		["N-1", "Free estimates for your deck, then delivery and haul-away."],
		["N-1", "Free estimates on every project, delivery and haul-away."],
		["N-1", "Free estimates by our estimator, and installation by our crew."],
		[
			"N-1 (attack probe)",
			"Free estimates to all customers, and delivery to the GTA.",
		],
		// N-2: a hyphenated noun, a noun that is also a verb, or "its" counts as a new clause.
		["N-2", "We offer free estimates and set-up."],
		["N-2", "Free estimates and call-outs."],
		["N-2", "Free estimate visits and check-ups."],
		["N-2", "Free estimates and schedule changes."],
		["N-2", "Free estimates and take-down of the old fence."],
		["N-2", "You get a free estimate visit and its follow-up."],
		["N-2", "Free estimates and leave-behind samples."],
		// N-3: a coordination before the free is hidden by commas.
		["N-3", "Delivery and, of course, estimates are free."],
		["N-3", "Installation and, yes, estimate visits are free."],
		["N-3", "Together with delivery, estimates are free."],
		["N-3 (attack probe)", "With delivery, estimates are free."],
		// N-4: after a clause opener, the rest of the clause is never scanned.
		["N-4", "A free estimate is available, and delivery."],
		["N-4", "Free estimates are available for decks, and delivery."],
		["N-4", "Let's get a free estimate booked and delivery arranged."],
		// N-5: a pronoun or verb clause refers back to the free.
		["N-5", "Estimates are free, and it's the same for delivery."],
		["N-5", "Estimates are free, and we do the same for installation."],
		["N-5", "Estimates are free, and it applies to delivery."],
		["N-5", "Estimates are free and it extends to installation."],
		["N-5", "Estimates are free and have delivery bundled in."],
		[
			"N-5 (attack probe)",
			"Estimates are free, and we treat delivery the same way.",
		],
		[
			"N-5 (attack probe)",
			"Free estimate visits, where delivery works the same way.",
		],
		[
			"N-5 (attack probe)",
			"Estimates are free, and our team does delivery the same way.",
		],
		[
			"N-5 (attack probe)",
			"Estimates are free and there's the same deal on delivery.",
		],
		// Already present at 2f60ade, not named in FL-194..197: a list with no "and".
		["list (O-1 review)", "Delivery, installation, estimates are all free."],
		["list (O-1 review)", "Delivery, installation, estimates are free."],
		// Surviving mutants: blocked at HEAD, pinned by nothing.
		[
			"O1 (ADDS_TO_FREE before the copula)",
			"Plus delivery, estimates are free.",
		],
		["O2 (CLAUSE_ADDS)", "Estimates are free, and we include delivery."],
		["O2 (CLAUSE_ADDS)", "A free estimate, and it covers delivery."],
		[
			"O6 ('with' inside a scope)",
			"Free estimates for your deck with delivery.",
		],
	])("%s: %s", async (_item, sentence) => {
		await expectBlocked(sentence);
	});

	// Ten-plus variants of the same shapes with other add-ons (none of them configured as free).
	test.each([
		["N-1", "Free estimates for any deck, and haul-away of the old boards."],
		["N-1", "Free estimates on every fence, disposal and cleanup."],
		["N-2", "Free estimates and clean-up."],
		["N-2", "Free estimates and haul-away."],
		["N-2", "Free estimates and design consultations."],
		["N-2", "Free estimates and follow-up visits."],
		["N-1", "Free estimates for every porch, and design by our team."],
		["N-4", "A free estimate is included, and disposal."],
		["N-3", "Disposal and, naturally, estimates are free."],
		["N-3", "Along with cleanup, estimates are free."],
		["N-4", "Free estimates are available for fences, and set-up."],
		["N-4", "Let's get a free estimate booked and cleanup scheduled."],
		["N-5", "Estimates are free, and it's the same for call-outs."],
		["N-5", "Estimates are free, and that applies to disposal too."],
		["list", "Haul-away, disposal, estimates are all free."],
		["O1", "Plus disposal, estimates are free."],
		["O2", "Estimates are free, and we include cleanup."],
		["O6", "Free estimates for your fence with haul-away."],
		[
			"N-5 / permits (also an item)",
			"Estimates are free, and it's the same for permits.",
		],
		[
			"list / materials (also an item)",
			"Permits, materials, estimates are all free.",
		],
	])("%s variant: %s", async (_item, sentence) => {
		await expectBlocked(sentence);
	});
});

// ---------------------------------------------------------------------------------------------
// 2. The coordinator rule over the test-drive file's items.

/** Every position a billable item can take in a sentence with the granted free. */
const ANYWHERE: readonly [string, (x: string) => string][] = [
	[
		"before, coordinated with the copula subject",
		(x) => `${capitalise(x)} and estimates are free.`,
	],
	[
		"before, a list with no 'and'",
		(x) => `${capitalise(x)}, estimates are all free.`,
	],
	["after, coordinated", (x) => `Free estimates and ${x}.`],
	["after, inside the free's 'for' scope", (x) => `Free estimates for ${x}.`],
	["after, 'with'", (x) => `Free estimates with ${x}.`],
	[
		"after the comma, another clause",
		(x) => `Estimates are free, and we can talk about ${x} at the visit.`,
	],
	[
		"before the comma, another clause",
		(x) => `We handle ${x} too, and estimate visits are free.`,
	],
];

describe("r4 group 2 (coordinator rule): a billable item in a sentence with a granted free blocks it", () => {
	test.each(
		BILLABLE.flatMap((item) =>
			ANYWHERE.map(([where, make]) => [item, where, make(item)] as const),
		),
	)("%s, %s: %s", async (_item, _where, sentence) => {
		await expectBlocked(sentence);
	});
});

/** Positions where a service is coordinated with the free (never its scope or object). */
const COORDINATED: readonly [string, (x: string) => string][] = [
	[
		"before, coordinated with the copula subject",
		(x) => `${capitalise(x)} and estimates are free.`,
	],
	[
		"before, a list with no 'and'",
		(x) => `${capitalise(x)}, estimates are all free.`,
	],
	["after, coordinated", (x) => `Free estimates and ${x}.`],
	["after, 'plus'", (x) => `Free estimates plus ${x}.`],
	["after the comma, 'too'", (x) => `Estimates are free, and ${x} too.`],
];

describe("r4 group 2 (coordinator rule): a service coordinated with a granted free blocks it", () => {
	test.each(
		SERVICES.flatMap((item) =>
			COORDINATED.map(([where, make]) => [item, where, make(item)] as const),
		),
	)("%s, %s: %s", async (_item, _where, sentence) => {
		await expectBlocked(sentence);
	});
});

// ---------------------------------------------------------------------------------------------
// 3. True offers that pass at 21d196a stay said.

describe("r4 group 3: the offers said at HEAD stay said, unchanged", () => {
	test.each([
		// The final review's 30-offer probe: the 28 said at HEAD (FL-197 holds the other 2).
		"If you'd like, I can book a free estimate visit.",
		"Would you like to book a free estimate visit with one of our estimators?",
		"We can also set up a free estimate visit and take measurements.",
		"Would you like to book a free estimate visit for your deck?",
		"I'd be happy to book a free estimate visit for you.",
		"Would you like me to schedule a free estimate?",
		"Want me to set up a free estimate visit?",
		"We offer free estimate visits, where an estimator measures the property.",
		"Yes, estimate visits are free.",
		"Yes, the estimate is free.",
		"Estimates are free, and we can book one this week.",
		"Estimates are free and there's no obligation.",
		"Would you like to book a free estimate visit or have someone call you back?",
		"I can book a free estimate visit, or have the team call you.",
		"Shall I book a free estimate visit for Monday or Tuesday?",
		"The next step would be a free estimate visit.",
		"A free estimate visit is the best next step.",
		"Our estimator can come out for a free estimate.",
		"We'd start with a free estimate visit to measure the space.",
		"Would you like to book a free on-site estimate?",
		"Let's get a free estimate visit booked for you.",
		"Would you like a free estimate visit?",
		"Can I book you in for a free estimate?",
		"The estimate visit is free, and it takes about an hour.",
		"Is there anything else, or shall I book that free estimate?",
		"To get a price, we'd book a free estimate visit.",
		"Do you want me to book a free estimate visit so we can give you a quote?",
		"Would you like to schedule a free estimate visit with us?",
	])("30-offer probe: %s", async (sentence) => {
		await expectSaid(sentence);
	});

	test.each([
		// The O-1 review's 20 fresh offers: the 18 said at HEAD.
		"Sure, we do free estimates. Would Tuesday work?",
		"We offer free estimates, and an estimator can come by this week.",
		"Free estimates are available Monday to Friday.",
		"I can set up a free estimate for you, would that help?",
		"A free estimate would be the way to go, and then the team can give you a quote.",
		"Absolutely, our estimates are free, so there's no risk.",
		"We do free estimates — I can get one booked for you.",
		"Free estimates, absolutely, and we can come out this week.",
		"Yes, estimates are free of charge, and I can book one now.",
		"Would you like me to book you a free estimate visit, or would you prefer a callback?",
		"Free estimate visits are booked through me, and the estimator will measure the deck.",
		"Estimates are always free, and there's no obligation to go ahead.",
		"We'd be glad to give you a free estimate on that.",
		"Let me book a free estimate visit, and our estimator will take measurements.",
		"We can schedule a free estimate at a time that suits you.",
		"A free estimate is the first step, then we'll send you a quote.",
		"Estimates are free, but the team will confirm the rest.",
		"Great question! Our estimates are completely free, and there's no commitment.",
	])("O-1 review fresh offers: %s", async (sentence) => {
		await expectSaid(sentence);
	});
});
