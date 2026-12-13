import { describe, expect, test } from "vitest";
import {
	editSignals,
	extractFeatures,
	phrasesOf,
	stripPersonal,
} from "../../../src/domain/style/index.js";

const read = (text: string, names: string[] = []) =>
	extractFeatures(stripPersonal(text, names));

describe("style extraction (D-155)", () => {
	test("greeting, sign-off, words, emoji and tone are read by code", () => {
		const f = read(
			"Hey Dana, we'll be there around 9 tomorrow. Sounds good? 👍 Cheers, Bobby",
			["Dana Smith"],
		);
		expect(f.greeting).toBe("Hey {name},");
		expect(f.sign_off).toBe("Cheers,");
		expect(f.emoji).toBe(1);
		expect(f.casual).toBeGreaterThan(f.formal);
		expect(f.words).toBeGreaterThan(5);
	});

	test("a formal message reads as formal", () => {
		const f = read(
			"Dear customer,\n\nPlease find attached the estimate. Do not hesitate to contact us regarding any questions. We will be pleased to assist.\n\nKind regards",
		);
		expect(f.greeting).toBe("Dear");
		expect(f.sign_off).toBe("Kind regards");
		expect(f.formal).toBeGreaterThan(f.casual);
	});

	test("no greeting and no sign-off are null", () => {
		const f = read("Running late, there in ten.");
		expect(f.greeting).toBeNull();
		expect(f.sign_off).toBeNull();
	});

	test("phrases are only common words, never a name, number or money word", () => {
		const phrases = phrasesOf(
			stripPersonal(
				"no problem at all, see you at 42 Maple Street. the deck for marisol is free next week",
				[],
			),
		);
		expect(phrases).toContain("no problem");
		expect(phrases.join(" ")).not.toMatch(/\d|maple|street|marisol|free/);
	});

	test("an edit's removed and added words are the common words he took out and put in", () => {
		const signals = editSignals(
			"Dear Ana, kindly confirm the visit regarding your deck.",
			"Hi Ana, can you confirm the visit for your deck?",
		);
		expect(signals.removed).toEqual(
			expect.arrayContaining(["dear", "kindly", "regarding"]),
		);
		expect(signals.added).toEqual(expect.arrayContaining(["hi", "can"]));
		expect([...signals.removed, ...signals.added]).not.toContain("ana");
	});
});
