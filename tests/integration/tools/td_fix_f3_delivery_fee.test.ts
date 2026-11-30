// td-fix F-3 (test day 2026-11-30, call 5379f151 and the website chat): asked about delivery to
// Mississauga, the receptionist said "I don't have the fee amount". The `delivery` topic says only
// "There is a delivery fee per order"; the $45 is in `pricing.fees` (id delivery) and is used in
// quotes, but get_business_info never reads it, and no tool result puts 4500 in the call's ledger,
// so the guard would block the model saying it.
//
// Frozen expectation: when a fee is configured whose id is the topic's id, the topic's answer
// includes the fee's amount (spoken by code) and the result carries the amount in cents, so the
// model may repeat "$45.00" (guard). Controls: no fee configured, or another topic, leaves the
// answer exactly as configured and the amount unspeakable.
import { afterEach, describe, expect, test } from "vitest";
import { guardSpokenClaims } from "../../../src/domain/safety/index.js";
import { CallHarness } from "./harness.js";

const DELIVERY_ANSWER =
	"We deliver materials inside our service area. There is a delivery fee per order.";
const HOURS_ANSWER = "The office is open Monday to Friday, 8 AM to 5 PM.";
const FEE = {
	id: "delivery",
	label: "Delivery fee",
	amount_cents: 4500,
	applies_to: "order",
	currency: "CAD",
};
const SENTENCE = "The delivery fee is $45.00 per order.";

function config(withFee: boolean) {
	return {
		locale: { default_country: "CA", currency: "CAD" },
		topics: {
			delivery: { answer: DELIVERY_ANSWER },
			hours: { answer: HOURS_ANSWER },
		},
		...(withFee ? { pricing: { fees: [FEE] } } : {}),
	};
}

let h: CallHarness | undefined;
afterEach(async () => {
	await h?.deps.close();
	h = undefined;
});

describe("F-3: the delivery answer includes the configured delivery fee", () => {
	test("the fee is spoken with the answer and may be repeated by the model", async () => {
		h = await CallHarness.open({ config: config(true) });
		const result = await h.tool("get_business_info", { topic: "delivery" });
		expect(result.status).toBe("ok");
		const speak = result.speak ?? "";
		expect(speak).toContain("We deliver materials inside our service area.");
		expect(speak).toMatch(/\$45(?:\.00)?\b/);
		expect(speak).toMatch(/\border\b/i);
		expect(guardSpokenClaims(SENTENCE, h.ledger).ok).toBe(true);
	});
});

describe("F-3 controls", () => {
	test("no fee configured: the answer as configured, the amount not speakable", async () => {
		h = await CallHarness.open({ config: config(false) });
		const result = await h.tool("get_business_info", { topic: "delivery" });
		expect(result.speak).toBe(DELIVERY_ANSWER);
		expect(guardSpokenClaims(SENTENCE, h.ledger).ok).toBe(false);
	});

	test("another topic gets no fee", async () => {
		h = await CallHarness.open({ config: config(true) });
		const result = await h.tool("get_business_info", { topic: "hours" });
		expect(result.speak).toBe(HOURS_ANSWER);
		expect(guardSpokenClaims(SENTENCE, h.ledger).ok).toBe(false);
	});
});
