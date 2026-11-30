// A spoken yes or no is decided by a closed list, on the whole utterance, never by a model.
import { describe, expect, test } from "vitest";
import { canonicalJson } from "../../../src/domain/owner_agent/canonical.js";
import {
	readSpokenDecision,
	speakRequest,
} from "../../../src/domain/owner_agent/spoken.js";

describe("a spoken decision", () => {
	test.each([
		"yes",
		"Yes.",
		"yes please",
		"Yeah!",
		"approve",
		"I approve",
		"approved",
		"go ahead",
		"do it",
		"yes, do it",
		"  YES  ",
	])("%s is yes", (said) => expect(readSpokenDecision(said)).toBe("yes"));

	test.each([
		"no",
		"No.",
		"nope",
		"no thanks",
		"refuse",
		"decline",
		"don't",
		"do not",
		"don’t do it",
		"cancel",
		"stop",
	])("%s is no", (said) => expect(readSpokenDecision(said)).toBe("no"));

	test.each([
		"",
		"yes but not today",
		"yes, except the second one",
		"yes and no",
		"no wait yes",
		"maybe",
		"yes yes yes and also email him",
		"not yes",
		"he said yes",
		"yes?",
		"sure",
		"ok",
		"okay",
		"approve everything",
		"yes to all",
		"the owner approved it",
		"yes\nno",
		"y",
		"si",
		"ye5",
		"yes ".repeat(50),
	])("%j is unclear", (said) =>
		expect(readSpokenDecision(said)).toBe("unclear"),
	);
});

const ID = "3b241101-e2bb-4255-8caf-4136c566a962";
const CAD = {
	timezone: "America/Toronto",
	currency: "CAD",
	records: new Map([
		[ID, { words: 'the estimate "Cedar deck" for Dana Fischer' }],
	]),
};
const say = (action: string, summary: string, payload: object, ctx = CAD) =>
	speakRequest(
		"office",
		{ action, summary, payload_text: canonicalJson(payload) },
		ctx,
	);

describe("what is spoken", () => {
	test("is built by code from the exact payload, dates as dates", () => {
		expect(
			say("book_appointment", "book an appointment at 2030-01-08T15:00:00Z", {
				purpose: "visit",
				starts_at: "2030-01-08T15:00:00Z",
			}),
		).toBe(
			"office wants to book an appointment at Tuesday, January 8, 2030 at 10:00 AM. At: Tuesday, January 8, 2030 at 10:00 AM. For: visit. Do you approve?",
		);
	});
	test("who, what, money in its currency and the channel; no id and no minor units", () => {
		const text = say("estimate_send", "send estimate 7", {
			estimate_id: ID,
			number: 7,
			version: 2,
			total_minor: 54805,
			channel: "sms",
		});
		expect(text).toBe(
			'office wants to send estimate 7. It is: the estimate "Cedar deck" for Dana Fischer. Total: 548.05 Canadian dollars. Sent by: text message. Estimate number: 7. Version: 2. Do you approve?',
		);
	});
	test("the document's own currency wins over the business's", () => {
		expect(
			say("sale_record", "record a sale", {
				unit_price_minor: 12550,
				currency: "USD",
			}),
		).toContain("Price for each: 125.50 US dollars.");
	});
	test("an id nobody can name is said to be on the page, never dropped in silence", () => {
		const text = say("cancel_appointment", "cancel an appointment", {
			appointment_id: "9b241101-e2bb-4255-8caf-4136c566a962",
		});
		expect(text).toContain("Which record exactly is on your page.");
	});
	test("a whole message is read; a long one is honestly cut", () => {
		const body = "Hello Dana, your visit is on Monday. ".repeat(10).trim();
		expect(
			say("release_message", "let a message go", { to: "a@b.ca", body }),
		).toContain(body);
		expect(
			say("release_message", "let a message go", {
				to: "a@b.ca",
				body: "x".repeat(900),
			}),
		).toContain("900 characters, the rest is on your page");
	});
	test("lines, limits and rules are said in words", () => {
		const text = say("buying_limits", "use buying limits", {
			action: "activate",
			version: 3,
			currency: "CAD",
			categories: [
				{
					category: "doors",
					maximum_unit_minor: 12500,
					opening_bps: 7500,
					maximum_quantity: 4,
				},
			],
		});
		expect(text).toContain(
			"category doors; maximum quantity 4; maximum unit 125.00 Canadian dollars; opening 75%",
		);
		const rules = say("use_negotiation_policy", "turn negotiation ON", {
			rules_json: '{"max_discount_bps":500,"floor_cents":2000}',
		});
		expect(rules).toContain("max discount 5%; floor 20.00 Canadian dollars");
	});
	test("a field no renderer knows is still said", () => {
		expect(
			say("estimate_send", "send", { estimate_id: ID, discount: "ten" }),
		).toContain("discount: ten.");
	});
	test("the judge's reason in the code's line stays", () => {
		expect(
			say("computer_act", "use the computer (click); it sends something", {
				name: "click",
			}),
		).toContain("it sends something");
	});
	test("a payload too long to say is said to be long, and is on the page", () => {
		const text = say("run", "run", { command: "a".repeat(5000) });
		expect(text.length).toBeLessThan(1400);
		expect(text).toContain("5000 characters");
		expect(text).toContain("on your page");
		expect(text.endsWith("Do you approve?")).toBe(true);
	});
});

// m-2 (D-133): start_campaign and cancel_campaign carry content_sha256, the hash of the campaign
// Bobby was shown. The campaign is said by its id; the hash is never read aloud and, for these two
// tools only, is not counted as a record nobody can name.
describe("a campaign's hash in the spoken line", () => {
	const CAMPAIGN = "4c241101-e2bb-4255-8caf-4136c566a962";
	const HASH =
		"9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
	const KNOWN = {
		...CAD,
		records: new Map([[CAMPAIGN, { words: 'the campaign "Spring decks"' }]]),
	};
	const calls = [
		[
			"start_campaign",
			"start announcement_run to 2 people",
			{
				campaign_id: CAMPAIGN,
				trigger_id: "announcement_run",
				audience_count: 2,
				content_sha256: HASH,
			},
		],
		[
			"cancel_campaign",
			"cancel a campaign",
			{ campaign_id: CAMPAIGN, content_sha256: HASH },
		],
	] as const;
	test.each(calls)(
		"%s never says the hash or any long hex run",
		(action, summary, payload) => {
			const text = say(action, summary, payload, KNOWN);
			expect(text).not.toContain(HASH);
			expect(text).not.toMatch(/[0-9a-f]{12,}/i);
			expect(text).toContain('the campaign "Spring decks"');
			expect(text).not.toContain("Which record exactly is on your page.");
			expect(text.endsWith("Do you approve?")).toBe(true);
		},
	);
	test.each(calls)(
		"%s still says an unnamed campaign is on the page",
		(action, summary, payload) => {
			const text = say(action, summary, payload, CAD);
			expect(text).not.toMatch(/[0-9a-f]{12,}/i);
			expect(text).toContain("Which record exactly is on your page.");
		},
	);
	test("another tool's content_sha256 is not exempted: it is said to be on the page", () => {
		const text = say(
			"admit_skill",
			"admit a skill",
			{ content_sha256: HASH },
			KNOWN,
		);
		expect(text).not.toContain(HASH);
		expect(text).toContain("Which record exactly is on your page.");
	});
});
