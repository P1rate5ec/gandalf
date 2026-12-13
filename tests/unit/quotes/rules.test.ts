import { describe, expect, test } from "vitest";
import { parseEstimateProposal } from "../../../src/domain/office/estimate_proposal.js";
import {
	checkMarkup,
	markupPercentText,
	priceLine,
} from "../../../src/domain/pricing/index.js";

describe("markups are decided in pricing (D-166)", () => {
	test("within the business's ceiling, never above the domain's", () => {
		expect(checkMarkup(1500, undefined)).toEqual({ ok: true, value: 1500 });
		expect(checkMarkup(100_000, undefined).ok).toBe(true);
		expect(checkMarkup(100_001, undefined).ok).toBe(false);
		expect(checkMarkup(2500, 25).ok).toBe(true);
		const over = checkMarkup(2501, 25);
		expect(over.ok).toBe(false);
		if (!over.ok) expect(over.error.message).toContain("25 percent");
		expect(checkMarkup(-1, 25).ok).toBe(false);
		expect(checkMarkup(1.5, 25).ok).toBe(false);
	});

	test("basis points as the office's percent words", () => {
		expect(markupPercentText(0)).toBe("0");
		expect(markupPercentText(1500)).toBe("15");
		expect(markupPercentText(1250)).toBe("12.5");
		expect(markupPercentText(1205)).toBe("12.05");
		expect(markupPercentText(-5)).toBeUndefined();
	});

	test("the line price is integer minor units, rounded once", () => {
		expect(
			priceLine({ quantity: "3", unit_minor: 333, markup_bps: 1000 }),
		).toEqual({ ok: true, value: 1099 });
	});
});

describe("a drafter's proposal is untrusted (D-166)", () => {
	const good = {
		title: "Cedar deck",
		lines: [
			{ item_code: "DECK-01", description: "Cedar decking", quantity: "12" },
		],
		questions: ["How high is the deck?"],
	};

	test("a well-formed proposal reads", () => {
		expect(parseEstimateProposal(good)).toEqual(good);
	});

	test("any field holding money or a percentage comes back empty", () => {
		const p = parseEstimateProposal({
			title: "Deck for $4,000",
			lines: [
				{ item_code: "", description: "Haul away, $250", quantity: "1" },
				{ item_code: "", description: "Markup 15%", quantity: "1" },
			],
			questions: ["Is CAD 300 ok?", "Which colour?"],
		});
		expect(p?.title).toBe("");
		expect(p?.lines.map((l) => l.description)).toEqual(["", ""]);
		expect(p?.questions).toEqual(["Which colour?"]);
	});

	test("extra fields, such as a price, make it no proposal at all", () => {
		expect(
			parseEstimateProposal({
				...good,
				lines: [{ ...good.lines[0], unit_price: 500 }],
			}),
		).toBeUndefined();
		expect(parseEstimateProposal({ ...good, total: 9 })).toBeUndefined();
		expect(parseEstimateProposal("lines")).toBeUndefined();
	});
});
