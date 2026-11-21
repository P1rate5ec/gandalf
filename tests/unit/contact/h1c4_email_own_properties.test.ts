// Sweep C, H1C-4: the spoken-email parser reads its word table (`SPOKEN_TOKENS` in
// src/domain/contact/email.ts) with a plain property look-up, so a spoken word that is the name of
// a property every object inherits is taken as a table entry. Tokens are lower-cased before the
// look-up, so the inherited names that can match are the all-lower-case ones: "constructor" (its
// value, the Object function, is joined in as source text) and "__proto__" (joined in as
// "[object Object]"). Both made a valid spoken address fail closed as invalid_email.
//
// Ruling (D-069, ruling 7; the sweep list): the parser reads own properties only, the way
// `digitOfWord` in src/receptionist/fallback_mode.ts does. A word that is not an own key of the
// table is ordinary text of the address.
import { describe, expect, test } from "vitest";
import { normalizeEmail } from "../../../src/domain/contact/index.js";

describe("H1C-4: a spoken email holding the name of an inherited property", () => {
	test.each([
		["constructor at example dot com", "constructor@example.com"],
		["__proto__ at example dot com", "__proto__@example.com"],
		["bob at constructor dot com", "bob@constructor.com"],
		["bob dot constructor at example dot com", "bob.constructor@example.com"],
		["Constructor at example dot com", "Constructor@example.com"],
		[
			"bob underscore __proto__ at example dot com",
			"bob___proto__@example.com",
		],
	])("%j is read as the address %j", (spoken, expected) => {
		expect(normalizeEmail(spoken)).toEqual({ ok: true, value: expected });
	});

	// Controls: these names have a capital letter, so the lower-cased token was never an inherited
	// name; they pass before and after the fix and pin that the fix does not change them.
	test.each([
		["toString at example dot com", "toString@example.com"],
		["hasOwnProperty at example dot com", "hasOwnProperty@example.com"],
		["valueOf at example dot com", "valueOf@example.com"],
		["bob at tostring dot com", "bob@tostring.com"],
	])("control: %j is read as the address %j", (spoken, expected) => {
		expect(normalizeEmail(spoken)).toEqual({ ok: true, value: expected });
	});

	// The typo rule (a literal "@" with stray spaces and no spoken word is refused, never glued)
	// must not take an inherited name for a spoken word.
	test.each([
		"constructor @example.com",
		"constructor bob@example.com",
		"__proto__ bob@example.com",
	])("a literal @ with a stray space and %j is still refused", (typed) => {
		const result = normalizeEmail(typed);
		expect(result.ok).toBe(false);
	});

	test("no part of an inherited value reaches the address", () => {
		for (const word of ["constructor", "__proto__"]) {
			const result = normalizeEmail(`${word} at example dot com`);
			expect(JSON.stringify(result)).not.toMatch(/function|native|object/i);
		}
	});

	// Review SCR-8: the table is read by the lower-cased word, so a table word said in capitals is
	// still its symbol (and the local part keeps its own capitals).
	test.each([
		["john AT example DOT com", "john@example.com"],
		["John Dot Smith At Example Dot Com", "John.Smith@example.com"],
		["a UNDERSCORE b Plus c at x dot io", "a_b+c@x.io"],
	])("a table word in capitals: %j is read as %j", (spoken, expected) => {
		expect(normalizeEmail(spoken)).toEqual({ ok: true, value: expected });
	});

	test("the table's own words are read as before", () => {
		expect(
			normalizeEmail("a underscore b dash c hyphen d plus e at x dot io"),
		).toEqual({ ok: true, value: "a_b-c-d+e@x.io" });
	});
});
