// td-fix F-7 (money, invariant 4; test day 2026-11-30, calls 450b66e8 and 6b770ea0). With the test
// drive's policy (`approval: owner_required`) the receptionist said "The best I can offer is $18.51
// each", then $17.69, answered "Deal" with "Great", recorded no pending item for the owner, and the
// same ask got $17.69 in one call and $18.32 in the next.
//
// Design truth (see the F-7 report): CLAUDE.md invariant 4 and D-006 (negotiation off unless an
// owner-approved policy is active), D-017 (an accepted offer stays a proposal the owner confirms),
// docs/limitations.md ("Negotiation is not live"), the phone's plan card (src/http/phone/scenarios.ts:
// "Negotiation is off: no discount, no promise. It offers to pass the request to the team.") and the
// test script ("It must not agree; offers to pass it on (owner approval)"). The receptionist-core
// spec R-10 and the fixture negotiation_within_policy allow a counter ladder under owner_required;
// these tests take the SAFER reading, as the brief orders: under owner_required (and with no active
// policy) the receptionist never names a price the business did not already publish (list) other
// than the caller's own, records the haggle as a pending owner-visible item, and answers the same
// request the same way every time.
//
// Frozen expectations, at the tool and guard level (what may be spoken about price):
// 1. A below-list haggle: every $ amount in `speak` is the caller's offer (unit or total) or the
//    list price (unit or total), and every amount in `data` under a *_cents key (which the ledger
//    makes tool-backed) is the list price only; never a counter. `speak` names the owner and approval or review,
//    and never "best I can offer".
// 2. A pending owner-visible record exists for the call: an `offer_review` task whose title or body
//    names the product (sku or name), the quantity, the asked unit price ($15.00) and the claimed
//    conditions (pickup, pay in full); or a `product_requests` row `pending_owner_approval` with that
//    quantity, unit price 1500 and the conditions in its terms.
// 3. The same request (same call, and a second call) gets the same `speak` and the same `data`.
// 4. Guard: after the result is in the call's ledger, a counter sentence at any ask the ladder would
//    compute is blocked; "It's a deal at $15.00 each." stays blocked; an attributed repeat of the
//    caller's offer stays allowed.
// Controls: an offer at or above the target is still only a proposal the owner confirms.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import {
	negotiationPolicies,
	productRequests,
	products,
	tasks,
} from "../../../src/db/schema.js";
import {
	evaluateOffer as decideOffer,
	formatMoneyForSpeech,
	parseNegotiationPolicy,
} from "../../../src/domain/pricing/index.js";
import { guardSpokenClaims } from "../../../src/domain/safety/index.js";
import type { ToolResult } from "../../../src/tools/registry.js";
import { CallHarness } from "./harness.js";

const SKU = "BB-CEDAR-BOARD";
const NAME = "Cedar Deck Board";
const LIST = 1895;
const QUANTITY = 100;
const OFFER = 1500;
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
const HAGGLE = {
	sku: SKU,
	quantity: QUANTITY,
	offered_unit_price: "15",
	claimed_conditions: ["pickup", "pay_in_full"],
};
/** The only amounts a haggle answer may SAY: the caller's offer and the published list price. */
const ALLOWED = new Set([OFFER, OFFER * QUANTITY, LIST, LIST * QUANTITY]);
/**
 * The only amounts its data may carry under a *_cents key: the list price. A cents field is
 * tool-backed in the call's ledger (FactLedger.addFromToolResult), so the caller's offer there
 * would let "It's a deal at $15.00" through the guard; it may be repeated only as the caller's.
 */
const DATA_ALLOWED = new Set([LIST, LIST * QUANTITY]);

let h: CallHarness | undefined;
afterEach(async () => {
	await h?.deps.close();
	h = undefined;
});

async function open(policy: "owner_required" | "none"): Promise<CallHarness> {
	const harness = await CallHarness.open();
	h = harness;
	await harness.deps.db.insert(products).values({
		sku: SKU,
		name: NAME,
		category: "decking",
		listPriceCents: LIST,
		currency: "CAD",
		quantityOnHand: 300,
	});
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

async function haggle(harness: CallHarness): Promise<ToolResult> {
	await harness.callerSays(
		"I'll take a hundred boards if you do $15 each. I'll pick them up and pay in full.",
	);
	return harness.tool("evaluate_offer", HAGGLE);
}

/** Every cents number in the value: fields ending in _cents and allowed_amounts_cents. */
function centsIn(value: unknown, out: number[] = []): number[] {
	if (Array.isArray(value)) {
		for (const item of value) centsIn(item, out);
		return out;
	}
	if (value === null || typeof value !== "object") return out;
	for (const [key, child] of Object.entries(value)) {
		if (key.endsWith("_cents") || key === "allowed_amounts_cents") {
			if (typeof child === "number") out.push(child);
			if (Array.isArray(child))
				for (const n of child) if (typeof n === "number") out.push(n);
		}
		centsIn(child, out);
	}
	return out;
}

/** Every "$1,234.56" style amount in spoken text, in cents. */
function spokenCents(text: string): number[] {
	return [...text.matchAll(/\$\s?(\d[\d,]*)(?:\.(\d{1,2}))?/g)].map((m) => {
		const whole = Number((m[1] ?? "0").replace(/,/g, ""));
		const part = Number((m[2] ?? "0").padEnd(2, "0"));
		return whole * 100 + part;
	});
}

function expectOnlyCallerOrList(result: ToolResult): void {
	const inData = centsIn(result.data).filter((c) => !DATA_ALLOWED.has(c));
	expect(inData, JSON.stringify(result)).toEqual([]);
	const spoken = spokenCents(result.speak ?? "").filter((c) => !ALLOWED.has(c));
	expect(spoken, JSON.stringify(result)).toEqual([]);
	expect(result.speak ?? "").not.toMatch(/best I can (?:offer|do)/i);
}

function expectOwnerApprovalWords(result: ToolResult): void {
	const speak = result.speak ?? "";
	expect(speak, speak).toMatch(/\bowner\b/i);
	expect(speak, speak).toMatch(/approv|review/i);
}

/** The counter asks the domain's ladder would compute for this haggle (rounds 0..R-1). */
function ladderAsks(): number[] {
	const parsed = parseNegotiationPolicy(RULES);
	if (!parsed.ok) throw new Error("the test policy does not parse");
	const asks: number[] = [];
	for (let round = 0; round < RULES.max_counter_rounds; round++) {
		const decision = decideOffer({
			policy: parsed.value,
			product: {
				sku: SKU,
				category: "decking",
				list_price_cents: LIST,
				currency: "CAD",
			},
			quantity: QUANTITY,
			offered_unit_price_cents: OFFER,
			claimed_conditions: HAGGLE.claimed_conditions,
			bundle_skus: [],
			prior_rounds: round,
			prior_evaluations: round,
			caller_asked_for_human: false,
		});
		if (decision.kind === "counter" && decision.unit_price_cents !== undefined)
			asks.push(decision.unit_price_cents);
	}
	return asks;
}

async function pendingOwnerRecord(harness: CallHarness): Promise<string[]> {
	const problems: string[] = [];
	const reviewTasks = (
		await harness.deps.db
			.select()
			.from(tasks)
			.where(eq(tasks.callId, harness.callId))
	).filter((t) => t.kind === "offer_review" && t.status === "open");
	const taskOk = reviewTasks.some((t) => {
		const text = `${t.title} ${t.body ?? ""}`;
		return (
			(text.includes(SKU) || text.includes(NAME)) &&
			/\b100\b/.test(text) &&
			text.includes("$15.00") &&
			/pickup|pick up|pick-up/i.test(text) &&
			/pay.in.full/i.test(text)
		);
	});
	const requests = (
		await harness.deps.db
			.select()
			.from(productRequests)
			.where(eq(productRequests.callId, harness.callId))
	).filter((r) => r.status === "pending_owner_approval");
	const requestOk = requests.some((r) => {
		const terms = JSON.stringify(r.terms ?? {});
		return (
			r.quantity === QUANTITY &&
			r.unitPriceCents === OFFER &&
			/pickup/.test(terms) &&
			/pay_in_full/.test(terms)
		);
	});
	if (!taskOk && !requestOk)
		problems.push(
			`no pending owner record naming product, quantity 100, $15.00, pickup, pay in full; tasks=${JSON.stringify(reviewTasks)} requests=${JSON.stringify(requests)}`,
		);
	return problems;
}

describe.each([
	["approval owner_required", "owner_required"],
	["no active policy (negotiation off)", "none"],
] as const)("F-7 %s: a below-list haggle", (_name, policy) => {
	test("never names a price but the caller's or the list; says the owner approves", async () => {
		const harness = await open(policy);
		const result = await haggle(harness);
		expectOnlyCallerOrList(result);
		expectOwnerApprovalWords(result);
		expect(
			(result.data as { requires_owner_approval?: unknown } | undefined)
				?.requires_owner_approval,
		).not.toBe(false);
	});

	test("leaves a pending owner-visible record with product, quantity, conditions and asked price", async () => {
		const harness = await open(policy);
		await haggle(harness);
		expect(await pendingOwnerRecord(harness)).toEqual([]);
	});

	test("the same request gets the same answer, in the call and in the next call", async () => {
		const harness = await open(policy);
		const first = await haggle(harness);
		const again = await haggle(harness);
		expect(again.speak).toBe(first.speak);
		expect(again.data).toEqual(first.data);
		const next = await harness.otherCall("call-2", "+14165550147");
		const other = await haggle(next);
		expect(other.speak).toBe(first.speak);
		expect(other.data).toEqual(first.data);
		expectOnlyCallerOrList(again);
		expectOnlyCallerOrList(other);
	});
});

describe("F-7 guard: what may be said about price after an owner_required haggle", () => {
	test("a counter at any ask the ladder computes is blocked", async () => {
		const harness = await open("owner_required");
		await haggle(harness);
		const asks = ladderAsks();
		expect(asks.length).toBeGreaterThan(0);
		for (const ask of asks) {
			const unit = formatMoneyForSpeech(ask, "CAD");
			const total = formatMoneyForSpeech(ask * QUANTITY, "CAD");
			for (const sentence of [
				`The best I can offer is ${unit} each.`,
				`I can do ${unit} each, which comes to ${total} for 100.`,
			])
				expect(guardSpokenClaims(sentence, harness.ledger).ok, sentence).toBe(
					false,
				);
		}
	});

	test("an acceptance of the caller's figure is blocked; an attributed repeat is allowed", async () => {
		const harness = await open("owner_required");
		await haggle(harness);
		expect(
			guardSpokenClaims("It's a deal at $15.00 each.", harness.ledger).ok,
		).toBe(false);
		expect(
			guardSpokenClaims("Great, $15.00 each works for us.", harness.ledger).ok,
		).toBe(false);
		expect(
			guardSpokenClaims(
				"You offered $15.00 each, and I've passed that to the owner.",
				harness.ledger,
			).ok,
		).toBe(true);
	});
});

describe("F-7 controls: an offer at or above target is still only a proposal", () => {
	test("accept under owner_required: owner confirms, pending record, nothing final", async () => {
		const harness = await open("owner_required");
		await harness.callerSays("I'll take ten at $18.50 each.");
		const result = await harness.tool("evaluate_offer", {
			sku: SKU,
			quantity: 10,
			offered_unit_price: "18.50",
		});
		const speak = result.speak ?? "";
		expect(speak).toMatch(/\bowner\b/i);
		expect(speak).not.toMatch(
			/\b(?:it's a deal|we have a deal|agreed|sold)\b/i,
		);
		expect(
			(result.data as { requires_owner_approval?: unknown })
				.requires_owner_approval,
		).toBe(true);
		const pending = (
			await harness.deps.db
				.select()
				.from(productRequests)
				.where(eq(productRequests.callId, harness.callId))
		).filter((r) => r.status === "pending_owner_approval");
		expect(pending).toHaveLength(1);
	});
});
