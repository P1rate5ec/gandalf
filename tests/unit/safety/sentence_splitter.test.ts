import { describe, expect, test } from "vitest";
import { SentenceSplitter } from "../../../src/domain/safety/index.js";

function run(deltas: string[]): string[] {
	const s = new SentenceSplitter();
	const out: string[] = [];
	for (const d of deltas) out.push(...s.push(d));
	out.push(...s.flush());
	return out;
}

describe("SentenceSplitter", () => {
	test("splits plain sentences", () => {
		expect(run(["Hello there. How can I help? Great!"])).toEqual([
			"Hello there.",
			"How can I help?",
			"Great!",
		]);
	});
	test("waits for the whitespace after a terminator", () => {
		const s = new SentenceSplitter();
		expect(s.push("Hello there.")).toEqual([]);
		expect(s.push(" Next")).toEqual(["Hello there."]);
		expect(s.flush()).toEqual(["Next"]);
	});
	test("flush returns the trailing partial sentence once", () => {
		const s = new SentenceSplitter();
		s.push("No end here");
		expect(s.flush()).toEqual(["No end here"]);
		expect(s.flush()).toEqual([]);
	});
	test("never splits inside an amount, even across deltas", () => {
		expect(run(["The total is $1,200.50 today. Thanks."])).toEqual([
			"The total is $1,200.50 today.",
			"Thanks.",
		]);
		expect(run(["The total is $1,200.", "50 today. Thanks."])).toEqual([
			"The total is $1,200.50 today.",
			"Thanks.",
		]);
		expect(run(["It is $1,", "200", ".", "50 ", "exactly. ", "Next."])).toEqual(
			["It is $1,200.50 exactly.", "Next."],
		);
	});
	test("never splits inside decimals", () => {
		expect(run(["A 2.5 inch pipe. Done."])).toEqual([
			"A 2.5 inch pipe.",
			"Done.",
		]);
	});
	test("a real sentence end after an amount splits", () => {
		expect(run(["That is $1,200. Anything else?"])).toEqual([
			"That is $1,200.",
			"Anything else?",
		]);
	});
	test.each([
		"We are at 12 Main St. in town.",
		"Turn right on Oak Ave. at the light.",
		"Ask Dr. Smith about it.",
		"We open at 8 a.m. on weekdays.",
		"Close at 5 p.m. sharp.",
		"It is No. 5 on the list.",
		"Mr. Jones and Mrs. Jones came.",
		"See e.g. the brochure.",
		"Ask J. Smith about it.",
		"On Blvd. Sunset we build.",
	])("does not split at an abbreviation: %s", (sentence) => {
		expect(run([sentence])).toEqual([sentence]);
	});
	test("abbreviation split across deltas", () => {
		expect(
			run(["Visit us at 12 Main S", "t. We open at 8 a.", "m. daily. Bye."]),
		).toEqual(["Visit us at 12 Main St. We open at 8 a.m. daily.", "Bye."]);
	});
	test("clusters of terminators and closing quotes stay with the sentence", () => {
		expect(run(['He said "stop." Then left... Really?! Yes.'])).toEqual([
			'He said "stop."',
			"Then left...",
			"Really?!",
			"Yes.",
		]);
	});
	test("newlines are boundaries after a terminator", () => {
		expect(run(["First.\nSecond.\n"])).toEqual(["First.", "Second."]);
	});
	test("character-by-character streaming equals one-shot", () => {
		const text =
			"Hello. The deck is $1,200.50 at 12 Main St. We open at 8 a.m. Right?";
		const oneShot = run([text]);
		expect(run([...text])).toEqual(oneShot);
		expect(oneShot).toEqual([
			"Hello.",
			"The deck is $1,200.50 at 12 Main St. We open at 8 a.m. Right?",
		]);
	});
	test("empty and whitespace-only deltas emit nothing", () => {
		expect(run(["", "   ", "\n"])).toEqual([]);
	});
});
