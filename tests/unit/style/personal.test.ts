import { describe, expect, test } from "vitest";
import {
	extractFeatures,
	holdsPersonal,
	PERSONAL_TEXT_MAX,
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

// Review F-10 (2026-12-13, D-161): the reviewer's adversarial cases. stripPersonal catches spelled
// phone numbers and spoken emails where it is cheap; lower-case names are out of its scope, so the
// guarantee rests on what extractFeatures keeps (greeting shapes, fixed closings, counts, and words
// of the fixed vocabulary). A later widening of either must keep every case here out of features.
describe("what a style learns never holds the customer's data (review F-10)", () => {
	const cases: [string, string[]][] = [
		["hi bob, the deck is done. talk soon", ["bob"]],
		["mary jones called about the fence", ["mary", "jones"]],
		["mrs o'brien wants the quote by friday", ["brien", "o'brien"]],
		[
			"call me at four one six five five five zero one four two",
			["four", "five", "zero", "one", "two", "six"],
		],
		[
			"or 416 five five five oh one four two works too",
			["five", "oh", "four", "two"],
		],
		[
			"write to bob dot smith at gmail dot com please",
			["bob", "smith", "gmail", "dot com"],
		],
		["it is on elm street near the school", ["elm"]],
		["Hi Priya, card 4111 1111 1111 1111 cvv 123", ["priya", "4111", "123"]],
	];
	test.each(cases)("%s", (text, leaks) => {
		const f = extractFeatures(stripPersonal(text));
		// Every word kept, as text: the greeting, the closing, the phrases and the words used.
		const kept = [f.greeting ?? "", f.sign_off ?? "", ...f.phrases, ...f.used]
			.join(" | ")
			.toLowerCase();
		const words = new Set(kept.split(/[^\p{L}'{}]+/u).filter((w) => w !== ""));
		for (const leak of leaks)
			if (leak.includes(" ")) expect(kept, leak).not.toContain(leak);
			else expect(words.has(leak), leak).toBe(false);
		expect(kept).not.toMatch(/\d/);
	});

	test("spelled phone numbers and spoken emails are replaced, and a number keeps the space before it", () => {
		expect(
			stripPersonal("call four one six five five five zero one four two today"),
		).toBe("call {number} today");
		expect(stripPersonal("write bob dot smith at gmail dot com")).toBe(
			"write {email}",
		);
		expect(stripPersonal("it is at 18 Birch Lane")).toBe("it is at {address}");
		// Ordinary words stay: a short count, "at" before a place.
		expect(stripPersonal("one or two coats, see you at noon")).toBe(
			"one or two coats, see you at noon",
		);
	});
});

// Re-review N-6 (2026-12-13, D-163): the spoken-email pattern was quadratic on a long run of
// "x dot y dot ..." with no "at" (200 KB took 6.6 s). The input is capped inside stripPersonal
// (nothing is learned from text over the cap), and the pattern is bounded, so it stays linear.
describe("stripPersonal stays fast on any input", () => {
	test("200 KB of a spoken-email lookalike finishes fast, and nothing of it is kept", () => {
		const big = `${"bob dot ".repeat(25_000)}at x`;
		expect(big.length).toBeGreaterThan(200_000);
		const started = performance.now();
		const out = stripPersonal(big);
		expect(performance.now() - started).toBeLessThan(250);
		expect(out).toBe("");
	});

	test("just under the cap, the same lookalike is linear (fast), and a real spoken email is still caught", () => {
		const near = `${"bob dot ".repeat(PERSONAL_TEXT_MAX / 8 - 1)}at x`;
		expect(near.length).toBeLessThanOrEqual(PERSONAL_TEXT_MAX);
		const started = performance.now();
		stripPersonal(near);
		expect(performance.now() - started).toBeLessThan(100);
		expect(stripPersonal("write to bob dot smith at gmail dot com today")).toBe(
			"write to {email} today",
		);
		expect(
			stripPersonal(
				"it is a dot b dot c dot d dot e at mail dot example dot com",
			),
		).toBe("it is {email}");
	});

	test("the cap is on the text as given, and text at the cap is still stripped", () => {
		const at = `Call 416 555 0142. ${"a".repeat(PERSONAL_TEXT_MAX - 19)}`;
		expect(at.length).toBe(PERSONAL_TEXT_MAX);
		expect(stripPersonal(at).startsWith("Call {number}.")).toBe(true);
		expect(stripPersonal(`${at}a`)).toBe("");
	});
});
