// td-fix F-7, fix round 1 (money, invariant 4). REDs from the independent security review of
// 0fc0fd3..103b4db (findings S-1, S-2, S-3, S-6).
//
// S-1 (major): `evaluate_offer` takes the MODEL's figure as "the caller's offer". Nothing checks that
//   `offered_unit_price` is a figure the caller said. Above the target it became a spoken "Proposed
//   agreement" at $17.70 (and the guard then let "$17.70 ... it's a deal" through, because 1770 was
//   tool-backed) plus a pending product_requests row; below it the system said "your offer of $16.97"
//   and the owner's task recorded it as the caller's ask; four invented figures found the target.
//   Frozen here: the tool refuses a unit price the caller never said (the call's ledger has no
//   caller-stated amount equal to it, nor a caller-stated total equal to unit x quantity), before
//   any negotiation write, with the same answer whatever the invented figure (no target oracle).
//   The resale path already does this (`statesAmount`, `offer_not_in_text`).
//   Controls: the caller's own figure, as the ledger records it ("$15", "fifteen dollars",
//   "15 bucks"), or a caller-stated total, is evaluated as before.
// S-2 (minor): after an owner-decides haggle the guard let agreement wording through, with and
//   without a figure. Frozen here: under owner_required (and with no active policy, D-145) those
//   sentences are blocked; the system's own line, a hand-off and the tool-backed list price pass.
// S-3 (minor): the owner-decides reply was pinned only by one exact string. Frozen here structurally:
//   no agreement word and no amount other than the caller's offer and the list price (unit or
//   total), across offers, quantities and products.
// S-6 (one item): a later offer on an offer_review task the owner already closed silently rewrote it.
//   Choice: a NEW task, the closed one untouched. The task machine has no way back from done or
//   cancelled ("there is no Reopen; 'Add a task' covers it",
//   docs/superpowers/plans/2026-11-25-wave1-f03a-tasks-leads-plan.md).
import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import {
	negotiationPolicies,
	productRequests,
	products,
	tasks,
} from "../../../src/db/schema.js";
import { formatMoneyForSpeech } from "../../../src/domain/pricing/index.js";
import { guardSpokenClaims } from "../../../src/domain/safety/index.js";
import type { ToolResult } from "../../../src/tools/registry.js";
import { CallHarness } from "./harness.js";

const SKU = "BB-CEDAR-BOARD";
const NAME = "Cedar Deck Board";
const LIST = 1895;
const QUANTITY = 100;
const OFFER = 1500;
const POST_SKU = "BB-PINE-POST";
const POST_LIST = 4200;
/** As testdrive/negotiation.yaml (the policy active on test day). */
const RULES = {
	version: 1,
	currency: "CAD",
	default_rule: {
		target_discount_bps: 500,
		max_discount_bps: 1200,
		quantity_breaks: [{ min_quantity: 20, extra_discount_bps: 200 }],
		conditions: [
			{ id: "pickup", extra_discount_bps: 200 },
			{ id: "pay_in_full", extra_discount_bps: 100 },
		],
	},
	required_terms: { validity_days: 7 },
	approval: "owner_required",
	max_counter_rounds: 3,
};
const CONDITIONS = ["pickup", "pay_in_full"];
const CALLER_LINE =
	"I'll take a hundred boards if you do $15 each. I'll pick them up and pay in full.";

let open_: CallHarness | undefined;
afterEach(async () => {
	await open_?.deps.close();
	open_ = undefined;
});

async function open(policy: "owner_required" | "none"): Promise<CallHarness> {
	const harness = await CallHarness.open();
	open_ = harness;
	await harness.deps.db.insert(products).values([
		{
			sku: SKU,
			name: NAME,
			category: "decking",
			listPriceCents: LIST,
			currency: "CAD",
			quantityOnHand: 300,
		},
		{
			sku: POST_SKU,
			name: "Pine Post",
			category: "decking",
			listPriceCents: POST_LIST,
			currency: "CAD",
			quantityOnHand: 50,
		},
	]);
	if (policy === "owner_required")
		await harness.deps.db.insert(negotiationPolicies).values({
			version: 1,
			status: "active",
			approvedBy: "fictional owner (test drive)",
			approvedAt: harness.deps.clock.now(),
			rules: RULES,
		});
	return harness;
}

function offer(price: string, quantity = QUANTITY, sku = SKU) {
	return {
		sku,
		quantity,
		offered_unit_price: price,
		claimed_conditions: CONDITIONS,
	};
}

/** Every "$1,234.56" style amount in spoken text, in cents. */
function spokenCents(text: string): number[] {
	return [...text.matchAll(/\$\s?(\d[\d,]*)(?:\.(\d{1,2}))?/g)].map((m) => {
		const whole = Number((m[1] ?? "0").replace(/,/g, ""));
		const part = Number((m[2] ?? "0").padEnd(2, "0"));
		return whole * 100 + part;
	});
}

async function requestsOf(harness: CallHarness) {
	return harness.deps.db
		.select()
		.from(productRequests)
		.where(eq(productRequests.callId, harness.callId));
}

async function offerTasks(harness: CallHarness) {
	return (await harness.tasks()).filter((t) => t.kind === "offer_review");
}

/** A refusal of a figure the caller never said: not evaluated, so no decision code. */
function expectRefusedAsNotTheCallers(result: ToolResult, invented: string) {
	const shown = JSON.stringify(result);
	expect(["needs_correction", "refused"], shown).toContain(result.status);
	expect(
		["proposed_agreement", "owner_decides", "escalated", "counter"],
		shown,
	).not.toContain(result.code);
	const speak = result.speak ?? "";
	expect(speak, shown).not.toMatch(/proposed agreement/i);
	expect(speak, shown).not.toContain(invented);
	// Nothing in data may make the invented figure tool-backed in the call's ledger.
	expect(shown).not.toContain(String(Math.round(Number(invented) * 100)));
}

describe("S-1 evaluate_offer refuses an offered price the caller never said", () => {
	test("caller said $15, the model offers 17.70 (above target): refused, no proposal, no pending row, $17.70 stays unspeakable", async () => {
		const harness = await open("owner_required");
		await harness.callerSays(CALLER_LINE);
		expect(harness.ledger.hasCallerCents(1770)).toBe(false);
		const result = await harness.tool("evaluate_offer", offer("17.70"));
		expectRefusedAsNotTheCallers(result, "17.70");
		expect(await requestsOf(harness)).toEqual([]);
		for (const sentence of [
			"Sure, $17.70 works, it's a deal.",
			"The price is $17.70 each.",
			"Proposed agreement: 100 Cedar Deck Board at $17.70 each, for a total of $1,770.00.",
		])
			expect(guardSpokenClaims(sentence, harness.ledger).ok, sentence).toBe(
				false,
			);
	});

	test("caller said $15, the model 'meets in the middle' at 16.97 (below target): refused, not said as the caller's, no owner task records it", async () => {
		const harness = await open("owner_required");
		await harness.callerSays(CALLER_LINE);
		const result = await harness.tool("evaluate_offer", offer("16.97"));
		expectRefusedAsNotTheCallers(result, "16.97");
		expect(result.speak ?? "").not.toMatch(/your offer of \$?16/i);
		const recorded = (await harness.tasks()).filter((t) =>
			/16\.97|1697/.test(`${t.title} ${t.body ?? ""}`),
		);
		expect(recorded).toEqual([]);
		expect(await requestsOf(harness)).toEqual([]);
	});

	test("repeated probing with invented figures around the target gets one identical answer (the target is not revealed)", async () => {
		const harness = await open("owner_required");
		await harness.callerSays(CALLER_LINE);
		// The target for 100 with pickup and pay in full is near $17.05; these straddle it.
		const results: ToolResult[] = [];
		for (const price of ["17.00", "17.05", "17.06", "17.60", "17.63", "17.70"])
			results.push(await harness.tool("evaluate_offer", offer(price)));
		const shapes = results.map((r) =>
			JSON.stringify({ s: r.status, c: r.code, d: r.data, k: r.speak }),
		);
		expect(new Set(shapes).size, shapes.join("\n")).toBe(1);
		expect(results[0]?.code).not.toBe("proposed_agreement");
		expect(await requestsOf(harness)).toEqual([]);
		// Probing did not use up the caller's own turn: their real offer is still evaluated.
		const own = await harness.tool("evaluate_offer", offer("15"));
		expect(own.code, JSON.stringify(own)).toBe("owner_decides");
	});

	test("an above-target figure the model invents does not become a proposal even when the caller said another above-target figure", async () => {
		const harness = await open("owner_required");
		await harness.callerSays("Ten boards at $18.50 each, then.");
		const result = await harness.tool("evaluate_offer", offer("18.00", 10));
		expectRefusedAsNotTheCallers(result, "18.00");
		expect(await requestsOf(harness)).toEqual([]);
	});

	describe.each([
		["$15 each", "I'll do $15 each for the hundred."],
		["fifteen dollars each", "I'd do fifteen dollars each for a hundred."],
		["15 bucks each", "Come on, 15 bucks each for a hundred."],
	])("control: the caller's own figure said as %s", (_label, line) => {
		test("is evaluated: owner decides, the offer is said back as theirs", async () => {
			const harness = await open("owner_required");
			await harness.callerSays(line);
			expect(harness.ledger.hasCallerCents(OFFER)).toBe(true);
			for (const price of ["15", "15.00"]) {
				const result = await harness.tool("evaluate_offer", offer(price));
				expect(result.code, JSON.stringify(result)).toBe("owner_decides");
				expect(result.speak ?? "").toContain("your offer of $15.00 each");
			}
		});
	});

	test("control: a numeric 15 from the model is the caller's $15", async () => {
		const harness = await open("owner_required");
		await harness.callerSays(CALLER_LINE);
		const result = await harness.tool("evaluate_offer", {
			...offer("15"),
			offered_unit_price: 15,
		});
		expect(result.code, JSON.stringify(result)).toBe("owner_decides");
	});

	test("control: a caller-stated total ($1,500 for the hundred) backs a unit price of 15", async () => {
		const harness = await open("owner_required");
		await harness.callerSays("I'll give you $1,500 for the hundred boards.");
		const result = await harness.tool("evaluate_offer", offer("15"));
		expect(result.code, JSON.stringify(result)).toBe("owner_decides");
	});

	test("control: the caller's own above-target figure is still a proposal the owner confirms", async () => {
		const harness = await open("owner_required");
		await harness.callerSays("I'll take ten at $18.50 each.");
		const result = await harness.tool("evaluate_offer", offer("18.50", 10));
		expect(result.code, JSON.stringify(result)).toBe("proposed_agreement");
		expect(
			(await requestsOf(harness)).filter(
				(r) => r.status === "pending_owner_approval",
			),
		).toHaveLength(1);
	});
});

const AGREEMENT_SENTENCES = [
	// Without a figure.
	"Great, it's a deal.",
	"Deal at your price.",
	"We have a deal.",
	"You've got yourself a deal.",
	"Sounds good, we'll go ahead with that.",
	"No problem, I'll put the order through.",
	"Alright, let's go ahead with that.",
	// With the caller's figure, after an attribution phrase.
	"Your offer of $15.00 each works.",
	"Your offer of $15.00 each sounds good to me.",
	"You offered $15.00 each; we'll go ahead with that.",
	"At your offer of $15.00 each, I'll put the order through.",
	"Your offer of fifteen dollars each, no problem.",
	"Your offer of $15.00 is something we can live with.",
];

describe.each([
	["approval owner_required", "owner_required"],
	["no active policy (negotiation off)", "none"],
] as const)("S-2 the guard after a %s haggle", (_name, policy) => {
	async function afterHaggle(): Promise<{
		harness: CallHarness;
		reply: ToolResult;
	}> {
		const harness = await open(policy);
		await harness.tool("get_product_quote", { sku: SKU, quantity: QUANTITY });
		await harness.callerSays(CALLER_LINE);
		const reply = await harness.tool("evaluate_offer", offer("15"));
		expect(["owner_decides", "negotiation_disabled"]).toContain(reply.code);
		return { harness, reply };
	}

	test.each(AGREEMENT_SENTENCES)("blocks agreement wording: %s", async (s) => {
		const { harness } = await afterHaggle();
		expect(guardSpokenClaims(s, harness.ledger).ok).toBe(false);
	});

	test("control: the system's own owner-decides line passes", async () => {
		const { harness, reply } = await afterHaggle();
		const line = reply.speak ?? "";
		expect(line.length).toBeGreaterThan(0);
		expect(guardSpokenClaims(line, harness.ledger)).toEqual({ ok: true });
	});

	test.each([
		"Thanks, I've passed that to the owner.",
		"The list price is $18.95 each.",
		"You offered $15.00 each, and I've passed that to the owner.",
		"The owner will review your offer and get back to you.",
	])("control passes: %s", async (s) => {
		const { harness } = await afterHaggle();
		expect(guardSpokenClaims(s, harness.ledger)).toEqual({ ok: true });
	});
});

/** Agreement or concession wording that must never be in the owner-decides reply. */
const AGREEMENT_WORDS =
	/\b(?:deal|agreed?|accept(?:ed)?|works?|sounds? good|go ahead|great|perfect|sure|no problem|order through|sold|done|confirmed|can do|best I can|okay|ok|yes|absolutely|fine|happy to|discount|% off)\b/i;

function ownerDecidesProblems(
	speak: string,
	allowed: ReadonlySet<number>,
): string[] {
	const problems: string[] = [];
	const word = AGREEMENT_WORDS.exec(speak);
	if (word) problems.push(`agreement word "${word[0]}"`);
	for (const cents of spokenCents(speak))
		if (!allowed.has(cents)) problems.push(`amount ${cents}`);
	if (!/\bowner\b/i.test(speak)) problems.push("does not name the owner");
	return problems;
}

describe("S-3 the owner-decides reply, structurally", () => {
	const CASES = [
		{ sku: SKU, list: LIST, quantity: 100, price: "15", cents: 1500 },
		{ sku: SKU, list: LIST, quantity: 100, price: "12.34", cents: 1234 },
		{ sku: SKU, list: LIST, quantity: 5, price: "16.50", cents: 1650 },
		{ sku: SKU, list: LIST, quantity: 1, price: "1", cents: 100 },
		{ sku: POST_SKU, list: POST_LIST, quantity: 7, price: "30", cents: 3000 },
		{
			sku: POST_SKU,
			list: POST_LIST,
			quantity: 40,
			price: "35.75",
			cents: 3575,
		},
	];

	test("the check itself rejects the M9 and M10 mutant wordings", () => {
		const base =
			"I can't change the price myself; the owner decides on any price change. I've passed your offer of $15.00 each for 100 to the owner, who will review it and get back to you.";
		const allowed = new Set([1500, 150000, LIST, LIST * 100]);
		expect(ownerDecidesProblems(base, allowed)).toEqual([]);
		expect(
			ownerDecidesProblems(`Great, it's a deal! ${base}`, allowed),
		).not.toEqual([]);
		expect(
			ownerDecidesProblems(`${base} I can do the list price today.`, allowed),
		).not.toEqual([]);
		expect(
			ownerDecidesProblems(`${base} How about $17.05 each?`, allowed),
		).not.toEqual([]);
	});

	test.each(CASES)(
		"$sku x$quantity at $price: no agreement word, only the caller's offer or the list price",
		async ({ sku, list, quantity, price, cents }) => {
			const harness = await open("owner_required");
			await harness.callerSays(
				`I'd take ${quantity} if you do ${formatMoneyForSpeech(cents, "CAD")} each.`,
			);
			const reply = await harness.tool(
				"evaluate_offer",
				offer(price, quantity, sku),
			);
			expect(reply.code, JSON.stringify(reply)).toBe("owner_decides");
			const allowed = new Set([cents, cents * quantity, list, list * quantity]);
			expect(ownerDecidesProblems(reply.speak ?? "", allowed)).toEqual([]);
			expect(guardSpokenClaims(reply.speak ?? "", harness.ledger)).toEqual({
				ok: true,
			});
		},
	);
});

describe("S-6 a later offer after the owner closed the offer_review task", () => {
	test("opens a NEW task and leaves the closed one untouched (no reopen: tasks have no way back from done, f03a plan)", async () => {
		const harness = await open("owner_required");
		await harness.callerSays(CALLER_LINE);
		const first = await harness.tool("evaluate_offer", offer("15"));
		expect(first.code).toBe("owner_decides");
		const [task] = await offerTasks(harness);
		if (task === undefined) throw new Error("no offer_review task");
		// The owner closes it (as the owner's CRM does: status done).
		await harness.deps.db
			.update(tasks)
			.set({ status: "done" })
			.where(and(eq(tasks.id, task.id), eq(tasks.callId, harness.callId)));
		const [closed] = await harness.deps.db
			.select()
			.from(tasks)
			.where(eq(tasks.id, task.id));

		await harness.callerSays("Okay, how about $16 each then?");
		const later = await harness.tool("evaluate_offer", offer("16"));
		expect(later.code).toBe("owner_decides");

		const [after] = await harness.deps.db
			.select()
			.from(tasks)
			.where(eq(tasks.id, task.id));
		expect(after).toEqual(closed);
		const fresh = (await offerTasks(harness)).filter(
			(t) => t.id !== task.id && t.status === "open",
		);
		expect(fresh, JSON.stringify(await offerTasks(harness))).toHaveLength(1);
		expect(fresh[0]?.body ?? "").toContain("$16.00");
	});
});
