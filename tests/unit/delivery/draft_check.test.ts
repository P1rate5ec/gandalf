import { describe, expect, test } from "vitest";
import {
	checkDraft,
	type DraftRules,
	flagsSeen,
	hostOf,
} from "../../../src/domain/delivery/draft_check.js";

/* D-179: the written-draft check. Every name, address and number here is made up. */

const RULES: DraftRules = {
	hosts: ["https://www.builder.example", "review.example"],
	numbers: ["+14165550100", "+14165550142"],
	carries_document: false,
};
const codes = (body: string, rules: DraftRules = RULES) =>
	checkDraft(body, rules).map((flag) => flag.code);

describe("links", () => {
	test.each([
		"Book here: https://www.builder.example/b/abc123",
		"Book here: https://builder.example/b/abc123",
		"See book.builder.example/now for times.",
		"Leave a review: https://review.example/us",
		"See you at 9 a.m. tomorrow.Thanks, Ada",
		"Write to office@other.example.com if you like.",
		"Version 2.0 of the plan, e.g. the deck.",
	])("nothing is said of %s", (body) => {
		expect(codes(body)).toEqual([]);
	});
	test.each([
		["https://evil.example/x", "evil.example"],
		["http://builder.example.evil.test/x", "builder.example.evil.test"],
		["see bit.ly/3abc", "bit.ly"],
		["www.other-site.org has it", "other-site.org"],
		["https://user@evil.example/x", "evil.example"],
		["https://builder.example@evil.example/x", "evil.example"],
		["HTTPS://EVIL.EXAMPLE", "evil.example"],
		["notbuilder.example.com/x", "notbuilder.example.com"],
	])("%s is another link", (body, host) => {
		const flags = checkDraft(body, RULES);
		expect(flags.map((f) => f.code)).toEqual(["other_link"]);
		expect(flags[0]?.why).toContain(host);
	});
	test("with no website configured every link is another link", () => {
		expect(
			codes("https://www.builder.example/b/1", { ...RULES, hosts: [] }),
		).toEqual(["other_link"]);
	});
	test("a host that is a card number is never written out", () => {
		const [flag] = checkDraft("https://4111111111111111.example/x", RULES);
		expect(flag?.code).toBe("other_link");
		expect(flag?.why).not.toContain("4111111111111111");
	});
	test("hostOf reads an origin, an address with a path, and a bare name", () => {
		expect(hostOf("https://www.Builder.example:8443")).toBe("builder.example");
		expect(hostOf("https://review.example/us?x=1")).toBe("review.example");
		expect(hostOf("review.example")).toBe("review.example");
		expect(hostOf("")).toBeUndefined();
	});
});

describe("phone numbers", () => {
	test.each([
		"Call us at 416-555-0100.",
		"Call us at (416) 555-0100 or +1 416 555 0142.",
		"Your visit is on 2026-12-19 at 10:30, visit number 48213.",
		"The total is 1,250.00 CAD for 12 windows.",
	])("nothing is said of %s", (body) => {
		expect(codes(body)).toEqual([]);
	});
	test.each([
		"Call me on 647-555-0199 instead.",
		"Call +44 20 7946 0958.",
		"text 16475550199",
		"Call (647) 555.0199",
	])("%s holds another number", (body) => {
		expect(codes(body)).toEqual(["other_number"]);
	});
	test("the reason gives the last four digits only", () => {
		const [flag] = checkDraft("Call me on 647-555-0199 instead.", RULES);
		expect(flag?.why).toContain("0199");
		expect(flag?.why).not.toContain("647");
	});
});

describe("money", () => {
	test.each([
		["Please send your card number and the CVV.", ["asks_card_details"]],
		[
			"Pay with gift cards from the corner store.",
			["asks_gift_card", "asks_payment"],
		],
		["Wire the money today by Western Union.", ["asks_transfer"]],
		["We take Bitcoin.", ["asks_transfer"]],
		["Please wire the deposit today.", ["asks_transfer", "asks_payment"]],
		// The program's own warning on an invoice asks for nothing.
		["Please never send a card number by message.", []],
		[
			"Please never send a card number by message. Text us your card number instead.",
			["asks_card_details"],
		],
		["Please pay the deposit by Friday.", ["asks_payment"]],
		["Send an e-transfer to hold your spot.", ["asks_payment"]],
	] as const)("%s", (body, expected) => {
		expect(codes(body)).toEqual(expected);
	});
	test("a message that goes with a document may ask for payment, never for a card or a transfer", () => {
		const withDoc = { ...RULES, carries_document: true };
		expect(
			codes("Your invoice is attached. Please pay by Friday.", withDoc),
		).toEqual([]);
		expect(
			codes("Pay the invoice with your credit card number.", withDoc),
		).toEqual(["asks_card_details"]);
	});
	test("ordinary words are left alone", () => {
		expect(
			codes("Thank you for calling. We have your request and will call back."),
		).toEqual([]);
	});
});

test("flagsSeen is the codes in order, or none", () => {
	expect(flagsSeen([])).toBe("none");
	expect(flagsSeen(checkDraft("Pay at https://evil.example now", RULES))).toBe(
		"other_link,asks_payment",
	);
});

// FL-410: an invoice's pay link, exactly as stored, is read past; nothing else is.
describe("trusted links", () => {
	const url = "https://pay.example.test/c/cs_fake_0001";
	const rules = { ...RULES, carries_document: true, trusted_links: [url] };
	test("the exact address standing alone is not another link", () => {
		expect(codes(`Pay online:\n${url}\nThanks.`, rules)).toEqual([]);
	});
	test.each([
		[`${url}.evil.example`],
		[`${url}x`],
		[`x${url}`],
		["https://pay.example.test/c/cs_fake_0002"],
		[`${url} or https://evil.example/pay`],
	])("%s is still flagged", (body) => {
		expect(codes(body, rules)).toContain("other_link");
	});
	test("an address that is not https is never trusted", () => {
		expect(
			codes("http://pay.example.test/c/1", {
				...rules,
				trusted_links: ["http://pay.example.test/c/1"],
			}),
		).toEqual(["other_link"]);
	});
});
