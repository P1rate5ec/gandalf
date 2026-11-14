import { describe, expect, it } from "vitest";
import {
	buildCallerDetailsReadBack,
	dedupeKey,
	parsePreferredContactMethod,
} from "../../../src/domain/contact/index.js";
import { expectErr } from "../../support/narrow.js";

describe("parsePreferredContactMethod", () => {
	const okCases: [string, string][] = [
		["text me", "sms"],
		["SMS please", "sms"],
		["call", "phone"],
		["phone", "phone"],
		["Give me a ring", "phone"],
		["email", "email"],
		["e-mail is best", "email"],
		["sms", "sms"],
	];
	it.each(okCases)("parses %j", (input, expected) => {
		expect(parsePreferredContactMethod(input)).toEqual({
			ok: true,
			value: expected,
		});
	});
	it.each(["", "carrier pigeon", "call or text"])("rejects %j", (input) => {
		const result = parsePreferredContactMethod(input);
		expect(expectErr(result).error.code).toBe("invalid_preferred_method");
	});
});

describe("buildCallerDetailsReadBack", () => {
	it("covers only provided fields in fixed order", () => {
		const text = buildCallerDetailsReadBack({
			preferred_method: "sms",
			address: "1234 Main Street",
			name: "John Smith",
			phone: "+12125550123",
			email: "jo@example.com",
		});
		expect(text).toBe(
			"I have your name as John Smith. Your phone number is 2 1 2, 5 5 5, 0 1 2 3. " +
				"Your email is j o at example dot com. Your address is 1 2 3 4 Main Street. " +
				"You prefer to be contacted by text message.",
		);
	});
	it("omits missing fields", () => {
		expect(buildCallerDetailsReadBack({ phone: "+12125550123" })).toBe(
			"Your phone number is 2 1 2, 5 5 5, 0 1 2 3.",
		);
	});
	it("is empty for no details and deterministic", () => {
		expect(buildCallerDetailsReadBack({})).toBe("");
		const d = { name: "A B", email: "a@b.co" };
		expect(buildCallerDetailsReadBack(d)).toBe(
			buildCallerDetailsReadBack({ ...d }),
		);
	});
	it.each([
		["phone", "You prefer to be contacted by phone call."],
		["email", "You prefer to be contacted by email."],
	] as const)("describes %s", (method, sentence) => {
		expect(buildCallerDetailsReadBack({ preferred_method: method })).toBe(
			sentence,
		);
	});
});

describe("dedupeKey", () => {
	const cases: [
		{ phone_e164?: string | null; email?: string | null },
		string | null,
	][] = [
		[{ phone_e164: "+12125550123", email: "A@B.com" }, "+12125550123"],
		[{ phone_e164: null, email: "A@B.com" }, "a@b.com"],
		[{ email: "  A@B.com " }, "a@b.com"],
		[{ phone_e164: "", email: null }, null],
		[{}, null],
	];
	it.each(cases)("keys %j", (input, expected) => {
		expect(dedupeKey(input)).toBe(expected);
	});
});
