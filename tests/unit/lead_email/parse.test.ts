// Lane leadintake (D-187): lead-notification emails are read by code. Every person, number and
// address below is made up (555 numbers, example domains).
import { describe, expect, test } from "vitest";
import {
	leadEmailSource,
	parseLeadEmail,
	postalCodeIn,
} from "../../../src/domain/lead_email/index.js";
import { FIXTURES } from "./fixtures.js";

describe("who sent it is decided by the From address", () => {
	test.each([
		["leads@homestars.com", "homestars"],
		["noreply@mail.homestars.com", "homestars"],
		["newlead@angi.com", "angi"],
		["leads@homeadvisor.com", "angi"],
		["no-reply@yelp.com", "yelp"],
		["do-not-reply@thumbtack.com", "thumbtack"],
		["messages@houzz.com", "houzz"],
		["local-services-noreply@google.com", "google_lsa"],
	])("%s is %s", (from, source) => {
		expect(leadEmailSource(from)).toBe(source);
	});

	test.each([
		"leads@homestars.com.example.net",
		"leads@nothomestars.com",
		"leads@yelp.co",
		"someone@google.com",
		"homestars.com@example.com",
		"not an address",
	])("%s is nobody's", (from) => {
		expect(leadEmailSource(from)).toBeUndefined();
	});

	test("a configured sender counts: a domain, or one whole address", () => {
		const senders = {
			website_form: ["forms@birchline.example"],
			yelp: ["biz-mail.example"],
		};
		expect(leadEmailSource("forms@birchline.example", senders)).toBe(
			"website_form",
		);
		expect(leadEmailSource("other@birchline.example", senders)).toBeUndefined();
		expect(leadEmailSource("x@sub.biz-mail.example", senders)).toBe("yelp");
		// Without configuration a website form has no sender at all.
		expect(leadEmailSource("forms@birchline.example")).toBeUndefined();
	});
});

describe("each marketplace's notification gives the customer, not the sender", () => {
	test.each(FIXTURES.map((f) => [f.title, f] as const))("%s", (_title, f) => {
		expect(
			parseLeadEmail(
				{ from_address: f.from, subject: f.subject, text: f.text },
				{
					default_country: "CA",
					...(f.senders === undefined ? {} : { senders: f.senders }),
				},
			),
		).toEqual(f.expected);
	});
});

describe("unknown stays unknown, and a forged sender is an ordinary mail", () => {
	const text = FIXTURES[0]?.text ?? "";
	test("the same words from another address are not a lead notification", () => {
		expect(
			parseLeadEmail({
				from_address: "leads@homestars.com.attacker.example",
				subject: "New lead from Dana Whitfield",
				text,
			}),
		).toBeUndefined();
	});

	test("a notification with nothing labelled has a source and nothing else", () => {
		expect(
			parseLeadEmail({
				from_address: "no-reply@yelp.com",
				subject: "Your weekly summary",
				text: "You had 4 page views. Call us at 416-555-0100 with questions.",
			}),
		).toEqual({
			source: "yelp",
			name: null,
			phone_e164: null,
			phone_raw: null,
			email: null,
			address: null,
			postal_code: null,
			job: null,
			description: null,
		});
	});

	test("a number with no country known is kept as written, never guessed", () => {
		const got = parseLeadEmail({
			from_address: "newlead@angi.com",
			subject: "New lead",
			text: "Name: Dana Whitfield\nPhone: 705-555-0142",
		});
		expect(got).toMatchObject({ phone_e164: null, phone_raw: "705-555-0142" });
	});

	test("a number after the footer line is the marketplace's, not the customer's", () => {
		const got = parseLeadEmail(
			{
				from_address: "newlead@angi.com",
				subject: "New lead",
				text: "Name: Dana Whitfield\n\n--\nPhone: 1-800-555-0199\nEmail: help@angi.com",
			},
			{ default_country: "CA" },
		);
		expect(got).toMatchObject({ phone_e164: null, email: null });
	});

	test("the sender's own address is never taken as the customer's", () => {
		const got = parseLeadEmail({
			from_address: "newlead@angi.com",
			subject: "New lead",
			text: "Name: Dana Whitfield\nEmail: newlead@angi.com",
		});
		expect(got?.email).toBeNull();
	});

	test("a name that is not a name is left out", () => {
		const got = parseLeadEmail({
			from_address: "newlead@angi.com",
			subject: "New lead",
			text: "Name: <script>alert(1)</script>\nPhone: +17055550142",
		});
		expect(got).toMatchObject({ name: null, phone_e164: "+17055550142" });
	});
});

describe("postal codes", () => {
	test.each([
		["12 Maple Court, Barrie, ON L4N 2B7", "L4N 2B7"],
		["l4n2b7", "L4N 2B7"],
		["455 Oak Avenue, Springfield, IL 62704", "62704"],
		["62704", "62704"],
		["12345 Main Street", null],
		["Barrie", null],
	])("%s -> %s", (text, expected) => {
		expect(postalCodeIn(text)).toBe(expected);
	});
});
