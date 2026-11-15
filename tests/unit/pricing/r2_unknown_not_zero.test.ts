// r2-money-leads, coordinator note: an unknown total is never spoken as zero.
// src/domain/pricing/speech.ts speaks `quote.total_cents ?? 0` when tax is included or added.
// quoteProduct never builds such a quote today, but the Quote type allows it, so this guard
// fails today and passes once the default is gone (by refusing, omitting the total, or making
// the state unrepresentable in the type, which would turn this file into a tsc error to review).
import { describe, expect, test } from "vitest";
import {
	describeQuoteForSpeech,
	type Quote,
} from "../../../src/domain/pricing/index.js";

function spoken(quote: Quote): string {
	try {
		return describeQuoteForSpeech(quote, "Cedar post");
	} catch (error) {
		// A refusal is acceptable: nothing is spoken.
		expect(error).toBeInstanceOf(Error);
		return "";
	}
}

const BASE: Quote = {
	sku: "CP-1",
	quantity: 1,
	unit_price_cents: 1250,
	subtotal_cents: 1250,
	fees: [],
	tax: { status: "included" },
	total_cents: null,
	currency: "USD",
	availability: "in_stock",
	facts: [1250],
};

describe("an unknown total is never spoken as $0.00", () => {
	test("tax included with no total", () => {
		expect(spoken(BASE)).not.toContain("$0.00");
	});

	test("tax added with no total", () => {
		expect(
			spoken({
				...BASE,
				tax: { status: "added", rate_bps: 1300, amount_cents: 163 },
			}),
		).not.toContain("$0.00");
	});
});
