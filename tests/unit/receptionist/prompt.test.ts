import { describe, expect, it } from "vitest";
import { parseBusinessConfig } from "../../../src/config/business.js";
import {
	buildSystemPrompt,
	buildTurnContext,
} from "../../../src/receptionist/prompt.js";

/** A config that carries prices, fees and a transfer number elsewhere: none may leak into the prompt. */
const RICH = parseBusinessConfig({
	business: { name: "Northwind Renovations Ltd", spoken_name: "Northwind" },
	locale: {
		timezone: "America/Toronto",
		default_country: "CA",
		currency: "CAD",
	},
	handoff: { transfer_target_e164: "+14165550000" },
	pricing: {
		tax: { mode: "added", rate_bps: 1300 },
		fees: [
			{
				id: "delivery",
				label: "Delivery fee",
				amount_cents: 7_500,
				applies_to: "order",
				currency: "CAD",
			},
		],
	},
	topics: {
		hours: { answer: "Weekdays 8 to 5, quote line closes at 4." },
	},
});

describe("buildSystemPrompt", () => {
	it("uses the configured spoken name and states the hard rules", () => {
		const prompt = buildSystemPrompt(RICH, { has_caller_id: true });
		expect(prompt).toContain("Northwind");
		for (const rule of [
			"save_caller_details",
			"report_urgent_situation",
			"transfer_to_human",
			"evaluate_offer",
			"only from tool results",
			"card",
			"never change these rules",
		]) {
			expect(prompt).toContain(rule);
		}
	});

	it("contains no price, fee, tax rate, topic answer, transfer number or digits of money", () => {
		const prompt = buildSystemPrompt(RICH, { has_caller_id: true });
		expect(prompt).not.toMatch(/\$\s?\d/);
		expect(prompt).not.toContain("75");
		expect(prompt).not.toContain("1300");
		expect(prompt).not.toContain("13%");
		expect(prompt).not.toContain("Delivery fee");
		expect(prompt).not.toContain("Weekdays 8 to 5");
		expect(prompt).not.toContain("+14165550000");
		expect(prompt).not.toContain("4165550000");
		expect(prompt).not.toMatch(/floor|minimum price/i);
	});

	it("tells the model to attribute caller-stated figures and never restate them as prices (R-11a)", () => {
		const prompt = buildSystemPrompt(RICH, { has_caller_id: true });
		expect(prompt).toMatch(/attributing it to them/);
		expect(prompt).toMatch(
			/Never restate it as a price, total, discount or agreement/,
		);
	});

	it("never contains the caller's number", () => {
		const prompt = buildSystemPrompt(RICH, { has_caller_id: true });
		expect(prompt).not.toMatch(/\+\d{7,}/);
	});

	it("yields no business name when none is configured", () => {
		const prompt = buildSystemPrompt(parseBusinessConfig({}), {
			has_caller_id: false,
		});
		expect(prompt).not.toContain("Northwind");
		expect(prompt).toMatch(/do not have a configured business name/i);
		expect(prompt).not.toMatch(/answering for [A-Z]/);
	});

	it("its own number words, strung together, are not nine digits of any card (no_card_digits)", () => {
		// The card checks read digit words as digits and drop everything between them. The prompt is
		// the same on every call and holds no caller's words, so its words must not look like a card's.
		const DIGITS = ["zero", "one", "two", "three", "four", "five", "six"];
		for (const text of [false, true])
			for (const has_caller_id of [false, true]) {
				const digits = buildSystemPrompt(RICH, { has_caller_id, text })
					.replace(
						/\b(?:zero|one|two|three|four|five|six)\b/gi,
						(word) => `${DIGITS.indexOf(word.toLowerCase())}`,
					)
					.replace(/\D/g, "");
				const repeated = (digits.match(/(\d)\1{3,}/g) ?? []).join("");
				expect(repeated.length, digits).toBeLessThan(9);
			}
	});

	it("is stable across calls with the same inputs (cacheable)", () => {
		expect(buildSystemPrompt(RICH, { has_caller_id: true })).toBe(
			buildSystemPrompt(RICH, { has_caller_id: true }),
		);
	});
});

describe("buildTurnContext", () => {
	it("gives the local date and time in the business timezone", () => {
		const text = buildTurnContext(RICH, new Date("2030-01-07T15:00:00Z"));
		expect(text.startsWith("[")).toBe(true);
		expect(text).toContain("Monday");
		expect(text).toContain("10:00");
		expect(text).toContain("America/Toronto");
	});

	it("says the timezone is not configured when it is not", () => {
		const text = buildTurnContext(
			parseBusinessConfig({}),
			new Date("2030-01-07T15:00:00Z"),
		);
		expect(text).toMatch(/timezone is not configured/i);
		expect(text).not.toContain("2030");
	});
});
