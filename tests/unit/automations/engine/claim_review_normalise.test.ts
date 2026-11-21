import { describe, expect, it } from "vitest";
import { planClaim } from "../../../../src/domain/automations/engine/claim.js";
import { MAX_INBOUND_TEXT_CHARS } from "../../../../src/domain/automations/engine/claim_contract.js";
import {
	boundInboundText,
	normaliseAddress,
	normaliseInstant,
} from "../../../../src/domain/automations/engine/claim_normalise.js";
import { canonicalPayload } from "../../../../src/domain/automations/engine/claim_payload_hash.js";
import {
	claimFor,
	dispositions,
	PHONE_B,
	planOf,
	sendsOf,
} from "../../../support/claim_world.js";
import { addMs, event, hours, NOW } from "./fixtures.js";

/*
 * Review round 2, ruling 7 (finding CLM-7): pins for the surviving mutants of the normal
 * forms (contract C1, C2) and of the canonical payload form (C9) that the review does
 * not mark equivalent. The code at edcb2b5 is right in each of these; nothing held it
 * there.
 *
 *   A41 the text bound off by one: a text of MAX_INBOUND_TEXT_CHARS + 1 reaches the
 *       engine uncut;
 *   R53 a number the phone library rewrote (a doubled country code, a national trunk
 *       zero after the country code) is accepted as the library's number;
 *   R56 an address input longer than any address is read anyway;
 *   R59 an email domain of a single label (pat@localhost) is accepted;
 *   R61 an instant is not read back, so an offset carries it out of the years the engine
 *       reads (a text like "+010000-01-01T..." is passed on);
 *   R65 an undefined member of the payload is written as null instead of left out;
 *   R70 any array-like (an array with another prototype) is written as a list.
 */

describe("C2: the inbound text bound is exact (A41)", () => {
	it("one over the bound is cut to the bound; at the bound, and under it, nothing is cut", () => {
		expect(MAX_INBOUND_TEXT_CHARS).toBe(4000);
		const over = "x".repeat(MAX_INBOUND_TEXT_CHARS + 1);
		expect(boundInboundText(over)).toBe("x".repeat(MAX_INBOUND_TEXT_CHARS));
		expect(boundInboundText(`${"y".repeat(MAX_INBOUND_TEXT_CHARS)}z`)).toBe(
			"y".repeat(MAX_INBOUND_TEXT_CHARS),
		);
		const at = "x".repeat(MAX_INBOUND_TEXT_CHARS);
		expect(boundInboundText(at)).toBe(at);
		expect(boundInboundText("STOP")).toBe("STOP");
		expect(boundInboundText("")).toBe("");
	});

	it("an inbound text one over the bound holds the contact; one at the bound is judged as words", () => {
		const over = claimFor("missed_call");
		over.facts.events.push(
			event("inbound_message", addMs(NOW, -hours(2)), {
				address: PHONE_B,
				text: "a".repeat(MAX_INBOUND_TEXT_CHARS + 1),
			}),
		);
		expect(dispositions(planOf(planClaim, over))).toEqual([
			{ kind: "skip", reason: "opt_out_uncertain" },
		]);
		const at = claimFor("missed_call");
		at.facts.events.push(
			event("inbound_message", addMs(NOW, -hours(2)), {
				address: PHONE_B,
				text: "a".repeat(MAX_INBOUND_TEXT_CHARS),
			}),
		);
		expect(sendsOf(planOf(planClaim, at))).toHaveLength(1);
	});
});

describe("C1: a number the library would rewrite has no normal form (R53)", () => {
	it.each([
		"+1 1 202 555 0123",
		"+1-1 202 555 0123",
		"+11 202 555 0123",
		"+44 0 20 7946 0958",
		"+33 0 1 23 45 67 89",
		"+61 0 2 9876 5432",
	])("%j is address_not_normalisable, never the library's number", (input) => {
		expect(normaliseAddress("sms", input)).toEqual({
			ok: false,
			reason: "address_not_normalisable",
		});
	});

	it.each([
		["+1 (202) 555-0123", "+12025550123"],
		["+44 20 7946 0958", "+442079460958"],
		["+33 1 23 45 67 89", "+33123456789"],
		["+61 2 9876 5432", "+61298765432"],
	] as const)(
		"%j, written as the number it is, normalises to %s",
		(input, e164) => {
			expect(normaliseAddress("sms", input)).toEqual({
				ok: true,
				address: e164,
				channel: "sms",
				kind: "phone_e164",
			});
		},
	);
});

describe("C1: over-long input and single-label domains (R56, R59)", () => {
	it("a number padded past the input bound is not read, even though it would parse", () => {
		const padded = `+1${" ".repeat(400)}2025550123`;
		expect(padded.length).toBeGreaterThan(320);
		expect(normaliseAddress("sms", padded)).toEqual({
			ok: false,
			reason: "address_not_normalisable",
		});
		expect(normaliseAddress("sms", `+1${" ".repeat(10)}2025550123`)).toEqual({
			ok: true,
			address: "+12025550123",
			channel: "sms",
			kind: "phone_e164",
		});
	});

	it.each(["pat@localhost", "pat@example", "PAT@LOCALHOST "])(
		"%j has a domain of one label: address_not_normalisable",
		(input) => {
			expect(normaliseAddress("email", input)).toEqual({
				ok: false,
				reason: "address_not_normalisable",
			});
		},
	);

	it("two labels are enough", () => {
		expect(normaliseAddress("email", " Pat@Example.COM ")).toEqual({
			ok: true,
			address: "pat@example.com",
			channel: "email",
			kind: "email",
		});
	});
});

describe("C1: an instant is read back before it is passed on (R61)", () => {
	it.each([
		"9999-12-31T23:00:00-05:00",
		"9999-12-31T23:59:59.999-00:01",
		"0000-01-01T00:30:00+01:00",
	])(
		"%s carries out of the years the engine reads: not normalisable",
		(input) => {
			expect(normaliseInstant(input)).toBeUndefined();
		},
	);

	it("an ordinary offset is read and given in UTC", () => {
		expect(normaliseInstant("2026-11-16T12:00:00-05:00")).toBe(
			"2026-11-16T17:00:00.000Z",
		);
	});

	it("a claim whose instant would carry out of range is not planned as a send", () => {
		const claim = claimFor("missed_call");
		claim.now = "9999-12-31T23:00:00-05:00";
		const result = planOf(planClaim, claim);
		expect(sendsOf(result)).toEqual([]);
		expect(dispositions(result)).toEqual([
			{ kind: "skip", reason: "instant_not_normalisable" },
		]);
	});
});

describe("C9: the canonical form leaves undefined members out and reads only real lists (R65, R70)", () => {
	it("an undefined member is left out at every depth, as JSON leaves it out", () => {
		expect(canonicalPayload({ b: 1, a: undefined })).toBe('{"b":1}');
		expect(canonicalPayload({ n: { x: undefined, y: [1] } })).toBe(
			'{"n":{"y":[1]}}',
		);
		expect(canonicalPayload({ a: undefined })).toBe("{}");
		expect(canonicalPayload({ a: null })).toBe('{"a":null}');
	});

	it("an array whose prototype is not Array.prototype is refused, not written as a list", () => {
		const bare = [1, 2];
		Object.setPrototypeOf(bare, null);
		class Listish extends Array<number> {}
		const derived = Listish.from([1]);
		for (const value of [bare, derived, { list: bare }])
			expect(() => canonicalPayload(value)).toThrow();
		expect(canonicalPayload([1, 2])).toBe("[1,2]");
	});
});
