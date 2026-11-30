// D-109 unit 3: an inbound text's body reaches the model. The path: carrier `Texts.answer`
// (src/http/carrier/texts.ts) -> `brain.text` -> POST /v1/text/messages (src/http/brain/
// text_routes.ts; WhatsApp goes as channel "sms" with a "whatsapp:" conversation id) ->
// TextConversations.talk (text_conversations.ts) -> the live session's caller input. A card
// number in the body must never reach the model's input, in any shape the call screen catches;
// the model sees CARD_REDACTION_MARK in its place. An ordinary text reaches it unchanged.
//
// What the model was given is read from the scripted model's recorded requests.
// Made-up names and numbers only: published test cards, 555 phone numbers.
import { afterEach, describe, expect, test } from "vitest";
import {
	ScriptedLlmClient,
	type ScriptedStep,
	say,
} from "../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import {
	CARD_REDACTION_MARK as MARK,
	passesLuhn,
} from "../../../src/domain/safety/index.js";
import { createTestDeps } from "../services/support.js";
import {
	AUTH,
	type BrainFixture,
	createBrainFixture,
} from "./brain_support.js";

const PHONE = "+14165550123";
const VISA = "4111111111111111";
const VISA_B = "4242424242424242";
const AMEX = "378282246310005";

let fx: BrainFixture | undefined;
let closeDeps: (() => Promise<void>) | undefined;
afterEach(async () => {
	await fx?.close();
	await closeDeps?.();
	fx = undefined;
	closeDeps = undefined;
});

const words = (text: string): ScriptedStep => ({ events: say(text) });

async function open(steps: ScriptedStep[]) {
	const deps = await createTestDeps({ locale: { default_country: "CA" } });
	closeDeps = () => deps.close();
	const llm = new ScriptedLlmClient(steps);
	fx = await createBrainFixture({ services: deps });
	const app = fx.build({ llm, reply_judge: new ScriptedReplyJudge([]) });
	await app.ready();
	let n = 0;
	const text = async (body: string, conversation_id = "c-1") => {
		const res = await app.inject({
			method: "POST",
			url: "/v1/text/messages",
			headers: { ...AUTH },
			payload: {
				channel: "sms",
				conversation_id,
				message_id: `m-${++n}`,
				from_e164: PHONE,
				text: body,
			},
		});
		expect(res.statusCode, res.body).toBe(200);
	};
	return { llm, text };
}

/** Everything the model was given, as text. */
const given = (llm: ScriptedLlmClient) => JSON.stringify(llm.requests);

/** The caller's texts in one request, in order (user messages only). */
const userTextsOf = (request: ScriptedLlmClient["requests"][number]) =>
	request.messages.flatMap((message) =>
		message.role === "user" ? [message.text] : [],
	);

/** Every 13 to 19 digit window of `digits` that passes Luhn. */
function luhnRunsIn(digits: string): string[] {
	const found: string[] = [];
	for (let at = 0; at < digits.length; at++)
		for (
			let length = 13;
			length <= 19 && at + length <= digits.length;
			length++
		)
			if (passesLuhn(digits.slice(at, at + length)))
				found.push(digits.slice(at, at + length));
	return found;
}

/** Eight-digit runs of the card found in the digits of what the model was given. */
function cardRunsIn(llm: ScriptedLlmClient, card: string): string[] {
	const digits = given(llm).replace(/\D/g, "");
	const found: string[] = [];
	for (let at = 0; at + 8 <= card.length; at++)
		if (digits.includes(card.slice(at, at + 8)))
			found.push(card.slice(at, at + 8));
	return found;
}

describe("a card number in an inbound text never reaches the model", () => {
	test.each([
		["spaced", "my card is 4111 1111 1111 1111, thanks", VISA],
		["dashed", "my card is 4111-1111-1111-1111, thanks", VISA],
		["run together", "my card is 4111111111111111, thanks", VISA],
		["dotted", "my card is 4242.4242.4242.4242, thanks", VISA_B],
		[
			"split by separator words",
			"my card is 4242 dash 4242 dash 4242 dash 4242, thanks",
			VISA_B,
		],
		[
			"joined by and",
			"my card is 4242 and 4242 and 4242 and 4242, thanks",
			VISA_B,
		],
		["an Amex in 4-6-5", "my card is 3782 822463 10005, thanks", AMEX],
		[
			"full-width digits",
			"my card is ４１１１ １１１１ １１１１ １１１１, thanks",
			VISA,
		],
	])(
		"%s (sms): the model sees the mark and none of the digits",
		async (_shape, body, card) => {
			const { llm, text } = await open([words("Thanks.")]);
			await text(body);
			expect(llm.requests.length).toBeGreaterThan(0);
			expect(cardRunsIn(llm, card)).toEqual([]);
			expect(given(llm)).toContain(MARK);
		},
	);

	test("said in digit words: the model sees the mark and none of the words", async () => {
		const { llm, text } = await open([words("Thanks.")]);
		await text(
			"my card is four two four two four two four two four two four two four two four two, thanks",
		);
		expect(given(llm)).not.toContain("four two four two");
		expect(given(llm)).toContain(MARK);
	});

	test("a WhatsApp message: the model sees the mark and none of the digits", async () => {
		const { llm, text } = await open([words("Thanks.")]);
		await text("my card is 4111 1111 1111 1111, thanks", `whatsapp:${PHONE}`);
		expect(cardRunsIn(llm, VISA)).toEqual([]);
		expect(given(llm)).toContain(MARK);
	});

	test("guard: a card split over two texts: once whole, no later request holds either half", async () => {
		const { llm, text } = await open([words("Okay."), words("Thanks.")]);
		await text("my card is 4111 1111");
		await text("1111 1111");
		const last = JSON.stringify(llm.requests.at(-1));
		expect(last.replace(/\D/g, "")).not.toContain("41111111");
		expect(last.replace(/\D/g, "")).not.toContain("11111111");
		expect(last).toContain(MARK);
	});

	test("known limit (D-101 vault, not this lane): the first half reaches the model before the second arrives", async () => {
		// Pins today's behaviour so that a change shows up here. Only withholding digits before a
		// card is complete closes it.
		const { llm, text } = await open([words("Okay."), words("Thanks.")]);
		await text("my card is 4111 1111");
		expect(JSON.stringify(llm.requests.at(0))).toContain("4111 1111");
	});
});

describe("D-1 (fix round 1): a card whose first ten digits look like a phone never reaches the model", () => {
	test.each([
		["spaced, after my number is", "my number is 424 242 4242 424242"],
		["a Mastercard, after the number is", "the number is 555 555 5555 554444"],
		["an Amex, after call me at", "call me at 378 282 2463 10005"],
	])(
		"%s: the model sees the mark and none of the digits",
		async (_what, body) => {
			const { llm, text } = await open([words("Thanks.")]);
			await text(body);
			const card = body.replace(/\D/g, "");
			expect(cardRunsIn(llm, card)).toEqual([]);
			expect(given(llm)).toContain(MARK);
		},
	);

	test("D-118: the card's end glued to more digits in the next text never reaches the model", async () => {
		// 4242424242424242 is the longest Luhn prefix of 424242424242424299 (16, card-shaped). The
		// first request answers the first text, before the second arrives: it may hold the phone
		// alone (ten digits, no card yet; D-126). No request may hold a card: the joined digits of
		// the caller's texts in any one request hold no 13 to 19 digit Luhn window. And no digit of
		// the second text ever reaches the model (its glued "99" included: D-126).
		const { llm, text } = await open([words("Okay."), words("Thanks.")]);
		await text("my number is 424 242 4242");
		await text("42424299");
		expect(llm.requests.length).toBeGreaterThanOrEqual(2);
		llm.requests.forEach((request, at) => {
			const digits = userTextsOf(request).join(" ").replace(/\D/g, "");
			expect(luhnRunsIn(digits), `request ${at}`).toEqual([]);
			expect(digits, `request ${at}`).not.toContain("42424299");
		});
		const last = llm.requests.at(-1);
		const texts = last === undefined ? [] : userTextsOf(last);
		const second = texts.at(-1) ?? "";
		expect(second).toContain(MARK);
		expect(second.replace(/\D/g, "")).toBe("");
		expect(JSON.stringify(last)).toContain(MARK);
	});

	test("over two texts: no later request holds the phone-shaped first part or the rest", async () => {
		const { llm, text } = await open([words("Okay."), words("Thanks.")]);
		await text("my number is 424 242 4242");
		await text("424242");
		const last = JSON.stringify(llm.requests.at(-1)).replace(/\D/g, "");
		expect(last).not.toContain("4242424242");
		expect(JSON.stringify(llm.requests.at(-1))).toContain(MARK);
	});
});

describe("ordinary numbers in an inbound text reach the model unchanged", () => {
	test.each([
		["a phone number", "call me at 416 555 0199 tomorrow"],
		["an address", "The address is 1600 Main Street, unit 12"],
		["a date and a time", "Can you come on 2026-12-03 at 10:30?"],
		["an amount", "Budget is $12,500.00 for the deck"],
	])("guard: %s", async (_what, body) => {
		const { llm, text } = await open([words("Sure.")]);
		await text(body);
		expect(given(llm)).toContain(JSON.stringify(body).slice(1, -1));
	});
});

describe("D-119: a phone followed by digits whose joined window passes Luhn is masked (named limit)", () => {
	test("a phone with phone words, then an address number: the model sees neither", async () => {
		// 416 555 0199 and 1600 join into fourteen digits that pass Luhn. The call screen
		// (CardScreen, which joins across words) redacts the window from the phone's first digit on
		// Luhn alone (D-119, as on main; the over-masking is a named, measured limit, D-122).
		expect(passesLuhn("41655501991600")).toBe(true);
		const { llm, text } = await open([words("Sure.")]);
		await text("call me at 416 555 0199 about 1600 Main Street");
		const request = llm.requests.at(-1);
		const caller = (request === undefined ? [] : userTextsOf(request)).join(
			" ",
		);
		expect(caller).toContain(MARK);
		expect(caller).toContain("Main Street");
		expect(caller.replace(/\D/g, "")).toBe("");
		expect(given(llm)).not.toContain("555 0199");
		expect(given(llm)).not.toContain("1600");
	});
});
