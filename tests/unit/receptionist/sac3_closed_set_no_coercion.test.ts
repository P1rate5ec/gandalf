// Sweep C, SAC-3 (sweep A's registered test gap): no test failed when the closed-set membership
// check of an unusable response's reason, or of a refusal's category, was made through
// `String(value)`. The code is correct (`REASON_SET.has(value)` and `CATEGORY_SET.has(value)` in
// src/adapters/llm/port.ts, read by `unusableOf` in src/receptionist/dialogue_loop.ts); these are
// the pins. The frozen cases (sweep_a_r1_reason_closed_set.test.ts) are strings, numbers and one
// plain object, none of which turns into a word of the set when coerced to a string.
//
// A value that is NOT a word but whose string form IS one must be outside the set: an array of
// one word, an object whose `toString` or `Symbol.toPrimitive` gives a word, and a boxed string.
// Under the mutation `SET.has(String(value))` each of them is taken for the word and the value
// itself (not a string) is written to the audit row.
import { afterEach, describe, expect, test } from "vitest";
import {
	knownRefusalCategory,
	knownUnusableReason,
	LlmUnusableResponse,
	REFUSAL_CATEGORIES,
	type RefusalCategory,
	UNUSABLE_REASONS,
	type UnusableReason,
} from "../../../src/adapters/llm/port.js";
import { type ScriptedStep, say } from "../../../src/adapters/llm/scripted.js";
import { LINES } from "../../../src/receptionist/lines.js";
import {
	auditOf,
	collect,
	type Harness,
	openSession,
	said,
} from "./support.js";

/** The ways a value that is not the word can have the word as its string form. */
const COERCIBLE: { label: string; of: (word: string) => unknown }[] = [
	{ label: "an array holding the word", of: (word) => [word] },
	{
		label: "an object whose toString gives the word",
		of: (word) => ({ toString: () => word }),
	},
	{
		label: "an object whose Symbol.toPrimitive gives the word",
		of: (word) => ({ [Symbol.toPrimitive]: () => word }),
	},
	{ label: "a boxed string of the word", of: (word) => Object(word) },
];

describe("SAC-3: the port's membership checks never coerce the value to a string", () => {
	test("guard: each coercible form really has the word as its string form and is not the word", () => {
		for (const { of } of COERCIBLE) {
			const value = of("stop_refusal");
			expect(String(value)).toBe("stop_refusal");
			expect(typeof value).not.toBe("string");
		}
	});

	describe.each(COERCIBLE)("$label", ({ of }) => {
		test.each(UNUSABLE_REASONS)("reason %s: not a known reason", (word) => {
			expect(knownUnusableReason(of(word))).toBeUndefined();
		});

		test.each(REFUSAL_CATEGORIES)(
			"category %s: not a known category (null)",
			(word) => {
				expect(knownRefusalCategory(of(word))).toBeNull();
			},
		);
	});

	test("controls: every word itself is known, and null is no category", () => {
		for (const word of UNUSABLE_REASONS)
			expect(knownUnusableReason(word)).toBe(word);
		for (const word of REFUSAL_CATEGORIES)
			expect(knownRefusalCategory(word)).toBe(word);
		expect(knownRefusalCategory(null)).toBeNull();
		expect(knownRefusalCategory(undefined)).toBeNull();
		expect(knownUnusableReason(undefined)).toBeUndefined();
	});
});

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

const throws = (error: unknown): ScriptedStep => ({
	respond: () => {
		throw error;
	},
});

/** One caller turn whose model calls fail as scripted; the fallback's audit rows. */
async function fallbackRows(steps: ScriptedStep[]) {
	h = await openSession({ steps });
	await collect(h.session.greet());
	const events = await collect(
		h.session.handleInput({ kind: "speech", text: "I need a deck built." }),
	);
	const all = await auditOf(h.db);
	return {
		events,
		rows: all.filter((row) => row.action === "llm_fallback_entered"),
	};
}

// The same rule through the dialogue loop and into the fallback's audit row, so a coercion at
// either place (the port's check, or the loop handing it `String(error.reason)`) fails here.
describe("SAC-3: a coercible value never reaches the fallback's audit row as a word", () => {
	// One reason the loop does not retry, one it does, and the refusal (which reads the category).
	const REASONS = ["stop_max_tokens", "stream_incomplete", "stop_refusal"];

	describe.each(COERCIBLE)("$label", ({ of }) => {
		test.each(REASONS)(
			"reason %s: the row is exactly error_kind and error_class",
			async (word) => {
				const error = () => new LlmUnusableResponse(of(word) as UnusableReason);
				// Two steps: a reason outside the set is retried once, like any reason not ruled out.
				const { events, rows } = await fallbackRows([
					throws(error()),
					throws(error()),
				]);
				expect(said(events)).toContain(LINES.llm_fallback_apology);
				expect(rows).toHaveLength(1);
				expect(rows[0]?.data).toEqual({
					error_kind: "invalid_response",
					error_class: "LlmUnusableResponse",
				});
			},
		);

		test.each(["cyber", "other"])(
			"refusal with category %s: the row has refusal_category null",
			async (word) => {
				const { events, rows } = await fallbackRows([
					throws(
						new LlmUnusableResponse(
							"stop_refusal",
							of(word) as RefusalCategory,
						),
					),
					// A refusal is not retried; this step is never used.
					{ events: say("Never asked again.") },
				]);
				expect(said(events)).toContain(LINES.llm_fallback_apology);
				expect(rows).toHaveLength(1);
				expect(rows[0]?.data).toEqual({
					error_kind: "invalid_response",
					error_class: "LlmUnusableResponse",
					unusable_reason: "stop_refusal",
					refusal_category: null,
				});
			},
		);
	});
});
