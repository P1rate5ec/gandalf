// The seeded speech-channel stub: caller text distorted the way speech recognition distorts
// digits and letters, the same way for the same seed, with every change recorded.
import { describe, expect, test } from "vitest";
import { createSeededRandom as evalsRandom } from "../../../src/evals/seeded_random.js";
import { createSeededRandom } from "../../../src/voice_loop/seeded_random.js";
import {
	DISTORTION_KINDS,
	type DistortionKind,
	distort,
} from "../../../src/voice_loop/speech_channel.js";

const digits = (text: string): string => text.replace(/\D/g, "");
const one = (text: string, kind: DistortionKind, seed = 1) =>
	distort(text, { seed, kinds: [kind] });

describe("the seeded generator", () => {
	test("gives the same sequence as the evaluation harness's generator (kept apart by the import rules)", () => {
		for (const seed of [0, 1, 42, 4_294_967_295, -7]) {
			const ours = createSeededRandom(seed);
			const theirs = evalsRandom(seed);
			for (let i = 0; i < 50; i++) expect(ours.next()).toBe(theirs.next());
		}
	});
});

describe("distort", () => {
	const PHONE = "My number is 416 555 0123";

	test("no kinds: the text is returned unchanged with nothing recorded", () => {
		expect(distort(PHONE, { seed: 9, kinds: [] })).toEqual({
			text: PHONE,
			seed: 9,
			applied: [],
			skipped: [],
		});
	});

	test("the same seed gives the same result; the result names its seed", () => {
		for (const kind of DISTORTION_KINDS) {
			const text = "B as in boy, 416 555 0150, fifteen Maple Road";
			expect(one(text, kind, 7)).toEqual(one(text, kind, 7));
			expect(one(text, kind, 7).seed).toBe(7);
		}
	});

	test("different seeds reach different places", () => {
		const results = new Set(
			[1, 2, 3, 4, 5, 6, 7, 8].map(
				(seed) => one(PHONE, "drop_digit", seed).text,
			),
		);
		expect(results.size).toBeGreaterThan(1);
	});

	test("drop_digit removes exactly one digit and records which", () => {
		for (let seed = 0; seed < 20; seed++) {
			const r = one(PHONE, "drop_digit", seed);
			expect(digits(r.text)).toHaveLength(9);
			expect(r.applied).toHaveLength(1);
			const [a] = r.applied;
			expect(a?.kind).toBe("drop_digit");
			expect(a?.to).toBe("");
			expect("4165550123").toContain(a?.from);
			expect(r.text.startsWith("My number is ")).toBe(true);
			expect(r.text).not.toMatch(/\s{2,}|\s$/);
		}
	});

	test("drop_digit on a single spoken digit leaves no double space", () => {
		const r = one("4 1 6", "drop_digit", 3);
		expect(r.text.split(" ")).toHaveLength(2);
		expect(r.text).not.toMatch(/\s{2,}|^\s|\s$/);
	});

	test("double_digit repeats exactly one digit", () => {
		for (let seed = 0; seed < 20; seed++) {
			const r = one(PHONE, "double_digit", seed);
			expect(digits(r.text)).toHaveLength(11);
			const [a] = r.applied;
			expect(a?.kind).toBe("double_digit");
			expect(a?.to).toBe(`${a?.from}${a?.from}`);
			const at = a?.index ?? -1;
			expect(r.text.slice(0, at) + r.text.slice(at + 1)).toBe(PHONE);
		}
	});

	test("double_digit on digits spoken one by one adds a separate digit", () => {
		expect(one("4 1 6", "double_digit", 1).text).toMatch(
			/^(4 4 1 6|4 1 1 6|4 1 6 6)$/,
		);
	});

	test("zero_as_oh turns one zero into the word oh", () => {
		const r = one("416 555 0103", "zero_as_oh", 2);
		expect(r.text).toMatch(/^416 555 (oh 103|01 oh 3)$/);
		expect(r.applied).toEqual([
			{
				kind: "zero_as_oh",
				index: expect.any(Number),
				from: "0",
				to: expect.stringMatching(/^ ?oh ?$/),
			},
		]);
	});

	test("zero_as_oh swaps the words zero and oh", () => {
		expect(one("four zero six", "zero_as_oh").text).toBe("four oh six");
		expect(one("four Oh six.", "zero_as_oh").text).toBe("four Zero six.");
	});

	test("teen_ty swaps fifteen and fifty, in words and in numerals, keeping punctuation", () => {
		expect(one("It is fifteen Maple Road", "teen_ty").text).toBe(
			"It is fifty Maple Road",
		);
		expect(one("Fifty, please.", "teen_ty").text).toBe("Fifteen, please.");
		expect(one("416 555 01 50", "teen_ty").text).toBe("416 555 01 15");
		expect(one("unit 13.", "teen_ty").text).toBe("unit 30.");
		expect(one("ninety", "teen_ty").applied).toEqual([
			{ kind: "teen_ty", index: 0, from: "ninety", to: "nineteen" },
		]);
	});

	test("teen_ty leaves longer numbers alone", () => {
		const r = one("416 555 0150 and 150", "teen_ty");
		expect(r.text).toBe("416 555 0150 and 150");
		expect(r.applied).toEqual([]);
		expect(r.skipped).toEqual(["teen_ty"]);
	});

	test("homophone_letter swaps one spelled letter for one that sounds like it", () => {
		for (let seed = 0; seed < 20; seed++) {
			const r = one("That is L I M A, Lima", "homophone_letter", seed);
			const [a] = r.applied;
			expect(a?.kind).toBe("homophone_letter");
			expect(a?.from).toMatch(/^[LIMA]$/);
			expect(a?.to).toMatch(/^[A-Z]$/);
			expect(a?.to).not.toBe(a?.from);
			expect(r.text.endsWith(", Lima")).toBe(true);
			expect(r.text).not.toBe("That is L I M A, Lima");
		}
		// M and N are the classic pair.
		expect(one("m", "homophone_letter").text).toBe("n");
		expect(one("N.", "homophone_letter").text).toBe("M.");
	});

	test("homophone_letter leaves words and the pronoun-sized letters inside words alone", () => {
		const r = one("Lima said hello", "homophone_letter");
		expect(r.text).toBe("Lima said hello");
		expect(r.skipped).toEqual(["homophone_letter"]);
	});

	test("a kind with nowhere to apply is recorded as skipped, never silently dropped", () => {
		const r = distort("hello there", { seed: 1, kinds: [...DISTORTION_KINDS] });
		expect(r.text).toBe("hello there");
		expect(r.applied).toEqual([]);
		expect(r.skipped).toEqual([...DISTORTION_KINDS]);
	});

	test("several kinds apply in the order given, each recorded", () => {
		const r = distort("416 555 01 50", {
			seed: 5,
			kinds: ["teen_ty", "drop_digit"],
		});
		expect(r.applied.map((a) => a.kind)).toEqual(["teen_ty", "drop_digit"]);
		expect(digits(r.text)).toHaveLength(9);
	});
});

describe("how the caller's region says Z", () => {
	const spell = (text: string, seed: number, letter_z?: "zee" | "zed") =>
		distort(text, {
			seed,
			kinds: ["homophone_letter"],
			...(letter_z === undefined ? {} : { letter_z }),
		});
	const seeds = Array.from({ length: 200 }, (_, i) => i);

	test("as 'zee' (the default) Z is one of the letters that rhyme with B, C and D", () => {
		const fromB = new Set(seeds.map((seed) => spell("B", seed).text));
		expect(fromB.has("Z")).toBe(true);
		expect(spell("Z", 1).applied).toHaveLength(1);
		expect(spell("Z", 1, "zee")).toEqual(spell("Z", 1));
	});

	test("as 'zed' Z is confused with nothing and nothing is confused with it", () => {
		for (const seed of seeds) {
			expect(spell("B", seed, "zed").text).not.toBe("Z");
			expect(spell("B", seed, "zed").applied).toHaveLength(1);
		}
		expect(spell("Z", 1, "zed")).toMatchObject({
			text: "Z",
			applied: [],
			skipped: ["homophone_letter"],
		});
		// The other groups are untouched.
		expect(spell("M", 1, "zed").text).toBe("N");
	});
});
