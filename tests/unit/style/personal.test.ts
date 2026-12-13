import { describe, expect, test } from "vitest";
import {
	extractFeatures,
	holdsPersonal,
	stripPersonal,
} from "../../../src/domain/style/index.js";

describe("customer data is stripped before anything is learned (D-155)", () => {
	const text =
		"Hi Priya Raman, your quote is $4,250.00 for 18 Birch Lane. Call me at +1 (416) 555-0142 or write to priya.r@example.com, see https://example.com/q/77. Card 4111 1111 1111 1111. Postal M5V 2T6.";
	const clean = stripPersonal(text, ["Priya Raman"]);

	test("names, money, numbers, addresses, emails, links and cards are gone", () => {
		for (const leak of [
			"Priya",
			"Raman",
			"4,250",
			"4250",
			"Birch",
			"416",
			"555",
			"0142",
			"priya.r",
			"example.com",
			"4111",
			"M5V",
		])
			expect(clean).not.toContain(leak);
		expect(clean).not.toMatch(/\d/);
		expect(clean).toContain("{name}");
		expect(clean).toContain("{email}");
		expect(clean).toContain("{link}");
		expect(clean).toContain("{card}");
	});

	test("an unknown capitalised name mid-sentence is taken for a name", () => {
		expect(stripPersonal("Thanks, I told Marisol about it on Monday.")).toBe(
			"Thanks, I told {name} about it on Monday.",
		);
	});

	test("a known name written in lower case is removed too", () => {
		expect(stripPersonal("hey dana, all good", ["Dana"])).toBe(
			"hey {name}, all good",
		);
	});

	test("the features of stripped text hold nothing personal", () => {
		const json = JSON.stringify(extractFeatures(clean));
		for (const leak of ["Priya", "Raman", "Birch", "4111", "416", "example"])
			expect(json).not.toContain(leak);
	});

	test("an owner-typed setting with a number, link or card is refused", () => {
		expect(holdsPersonal("Call 555 0100")).toBe(true);
		expect(holdsPersonal("see www.example.com")).toBe(true);
		expect(holdsPersonal("Thanks, Bobby")).toBe(false);
	});
});
