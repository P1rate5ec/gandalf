// One script step as what goes over the wire (src/voice_loop/utterance.ts): the seed each step's
// speech channel gets (review VLR-12, mutant M26: the same seed for every step went unnoticed).
import { describe, expect, test } from "vitest";
import { utteranceOf } from "../../../src/voice_loop/utterance.js";

const DICTATE = {
	kind: "speech",
	text: "It is 416 555 0150.",
	distort: ["drop_digit"],
} as const;

describe("the seed of a step's speech channel", () => {
	test("it is fixed by the run's seed and the step's position, and recorded", () => {
		expect(utteranceOf(DICTATE, 3, 0).channel?.seed).toBe(2654435764);
		expect(utteranceOf(DICTATE, 3, 1).channel?.seed).toBe(1013904229);
		expect(utteranceOf(DICTATE, 4, 0).channel?.seed).toBe(2654435765);
	});

	test("two steps of one run never share a seed, so the same words are not distorted the same way twice by construction", () => {
		const seeds = new Set(
			Array.from(
				{ length: 50 },
				(_, i) => utteranceOf(DICTATE, 7, i).channel?.seed,
			),
		);
		expect(seeds.size).toBe(50);
	});

	test("a step's seed does not depend on the steps around it", () => {
		expect(utteranceOf(DICTATE, 3, 5)).toEqual(utteranceOf(DICTATE, 3, 5));
		expect(utteranceOf(DICTATE, 3, 5).channel?.seed).not.toBe(
			utteranceOf(DICTATE, 3, 4).channel?.seed,
		);
	});
});

describe("what each step becomes", () => {
	test("a cut-in while the answer streams and a hang-up mid-turn both interrupt after a number of sentences", () => {
		expect(
			utteranceOf(
				{
					kind: "barge_in_mid_stream",
					text: "Go on.",
					after_says: 2,
					heard_words: 3,
				},
				1,
				0,
			),
		).toEqual({
			input: { kind: "speech", text: "Go on." },
			interrupt: { after_says: 2, heard_words: 3, as: "barge_in" },
		});
		expect(
			utteranceOf(
				{ kind: "hangup_mid_turn", text: "Bye.", after_says: 1 },
				1,
				0,
			),
		).toEqual({
			input: { kind: "speech", text: "Bye." },
			interrupt: { after_says: 1, as: "hangup" },
		});
	});
});
