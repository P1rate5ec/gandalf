// S-1 (security review of 2026-11-25, High). Between or before the parts of a card the caller says
// or keys something with a digit in it that is not the card's: "one moment please", a 2 for no, a
// wrong key. The card still has to be withdrawn when it is whole: code never says its digits again,
// nothing confirms them, hanging up stores none, and no row or later model request keeps them. The
// last groups say what the rule for it must not lose.
import { afterEach, describe, expect, test } from "vitest";
import { CardScreen } from "../../../src/domain/safety/index.js";
import type { CallerInput } from "../../../src/receptionist/types.js";
import {
	actionsOf,
	CARD,
	type CardCall,
	cardCall,
	key,
	LEAK,
	PHONE,
	PHONE_SPOKEN,
	phones,
	revealed,
	saves,
	speak,
} from "./card_parts_support.js";

let c: CardCall | undefined;
afterEach(async () => {
	await c?.close();
	c = undefined;
});

/** A published Visa test number; every four digits of it are the same. */
const FOURS = "4242424242424242";
const spaced = (digits: string) => digits.replace(/(.{4})(?=.)/g, "$1 ");

interface Case {
	name: string;
	card: string;
	mode: "model" | "fallback";
	/** The first part; the model saves `phone` from it (model mode only). */
	first: CallerInput;
	phone: string;
	/** What comes between, and the rest of the card. */
	between: CallerInput[];
	rest: CallerInput;
}

function said(card: string): Pick<Case, "card" | "mode" | "first" | "phone"> {
	const part = card.slice(0, 12);
	return {
		card,
		mode: "model",
		first: speak(`my card is ${spaced(part)}`),
		phone: part,
	};
}

const CASES: Case[] = [CARD, FOURS].flatMap((card): Case[] => {
	const tail = card.slice(12);
	const mark = card === CARD ? "" : " (4242)";
	return [
		{
			...said(card),
			name: `"one moment please" between the parts${mark}`,
			between: [speak("one moment please")],
			rest: speak(tail),
		},
		{
			...said(card),
			name: `2 keyed for no between the parts${mark}`,
			between: [key("2")],
			rest: key(tail),
		},
		{
			...said(card),
			name: `"I have 2 cards" between the parts${mark}`,
			between: [speak("I have 2 cards")],
			rest: speak(tail),
		},
		{
			card,
			name: `one wrong key before the card, no model${mark}`,
			mode: "fallback",
			first: key(`1${card.slice(0, 11)}#`),
			phone: "",
			between: [],
			rest: key(`${card.slice(11)}#`),
		},
		{
			card,
			name: `one wrong key before the card, with the model${mark}`,
			mode: "model",
			first: key(`1${card.slice(0, 11)}#`),
			phone: `1${card.slice(0, 11)}`,
			between: [],
			rest: key(`${card.slice(11)}#`),
		},
		{
			card,
			name: `one wrong key between the parts, no model${mark}`,
			mode: "fallback",
			first: key(`${card.slice(0, 12)}#`),
			phone: "",
			between: [key("7#")],
			rest: key(`${tail}#`),
		},
		{
			card,
			name: `one wrong key between the parts, with the model${mark}`,
			mode: "model",
			first: key(`${card.slice(0, 12)}#`),
			phone: card.slice(0, 12),
			between: [key("7#")],
			rest: key(`${tail}#`),
		},
		{
			card,
			name: `2 keyed for no between the parts, no model${mark}`,
			mode: "fallback",
			first: key(`${card.slice(0, 12)}#`),
			phone: "",
			between: [key("2")],
			rest: key(`${tail}#`),
		},
	];
});

/** The call as far as the first part, read back to the caller. */
async function begun(item: Case): Promise<CardCall> {
	const call = await cardCall({ mode: item.mode });
	c = call;
	if (item.mode === "model") call.next(saves({ phone: item.phone }));
	const heard = await call.give(item.first);
	// The path under test ran: the part was read back.
	expect(revealed(heard, item.card)).toBeGreaterThanOrEqual(11);
	return call;
}

async function storesNothing(call: CardCall, card: string): Promise<void> {
	const kept = JSON.stringify(await phones(call.h.db));
	expect.soft(revealed(kept, card), kept).toBeLessThan(LEAK);
	expect.soft(await call.leaks(card)).toEqual({});
}

describe("S-1: a card in parts with another digit before or between them", () => {
	for (const item of CASES) {
		test(`${item.name}: hanging up stores nothing of it`, async () => {
			const call = await begun(item);
			for (const input of item.between) await call.give(input);
			await call.give(item.rest);
			await call.session.end("caller_hangup");
			await storesNothing(call, item.card);
		});

		test(`${item.name}: it is not said again, and no yes confirms it`, async () => {
			const call = await begun(item);
			for (const input of item.between) await call.give(input);
			for (const input of [item.rest, key("1"), speak("yes"), key("1")]) {
				const words = await call.give(input);
				expect.soft(revealed(words, item.card), words).toBeLessThan(LEAK);
			}
			await call.session.end("caller_hangup");
			expect
				.soft((await actionsOf(call.h.db)).map((a) => a.status))
				.not.toContain("confirmed");
			await storesNothing(call, item.card);
		});

		if (item.mode === "model")
			test(`${item.name}: no later model request holds it`, async () => {
				const call = await begun(item);
				for (const input of item.between) await call.give(input);
				const whole = call.mark();
				await call.give(item.rest);
				await call.give(speak("please have someone call me"));
				await call.give(speak("what happens now then"));
				expect(call.mark().model).toBeGreaterThan(whole.model);
				expect(call.requestLeak(whole, item.card)).toBeLessThan(LEAK);
			});
	}
});

/** The first four keys after which some window of `inputs` + keys passes Luhn by chance alone. */
function chanceKeys(inputs: readonly string[]): string {
	for (let n = 1000; n <= 9999; n++) {
		const screen = new CardScreen();
		inputs.forEach((text, seq) => {
			screen.push(seq, text, "speech");
		});
		const out = screen.push(inputs.length, `${n}#`, "keypad");
		if (out.burned.some((item) => item.seq === 0) && out.cards.length === 0)
			return String(n);
	}
	throw new Error("no chance window");
}

const GIVEN = `my number is ${PHONE_SPOKEN}`;
/**
 * The phone said with no phone words (D-109 R5). With "my number is" a complete phone closes its
 * group (D10, unit 2) and no later key can burn it by chance; said bare it stays open to the
 * chance window, which is what the chance pins below drive.
 */
const BARE = PHONE_SPOKEN;
const PHONE_WORDS = /\b(?:number|phone|cell|call|text|reach)\b/i;
const CONFIRMED = [
	{ raw: null, raw_confirmed: false, e164: `+1${PHONE}`, confirmed: true },
];

describe("S-1, what must go on working: a phone is not lost to digits that are no card", () => {
	test("a confirmed phone stays when later keys and its digits pass Luhn by chance", async () => {
		const call = await cardCall({ country: "CA" });
		c = call;
		call.next(saves({ phone: PHONE_SPOKEN }));
		expect(BARE).not.toMatch(PHONE_WORDS);
		await call.give(speak(BARE));
		await call.give(speak("yes"));
		expect(await phones(call.h.db)).toEqual(CONFIRMED);
		await call.give(key(`${chanceKeys([BARE, "yes"])}#`));
		await call.session.end("caller_hangup");
		expect(await phones(call.h.db)).toEqual(CONFIRMED);
	});

	test("a confirmed phone stays when a card is then given around a wrong key", async () => {
		const call = await cardCall({ country: "CA" });
		c = call;
		call.next(saves({ phone: PHONE_SPOKEN }));
		await call.give(speak(GIVEN));
		await call.give(speak("yes"));
		await call.give(key(`1${CARD.slice(0, 11)}#`));
		await call.give(key(`${CARD.slice(11)}#`));
		await call.session.end("caller_hangup");
		expect(await phones(call.h.db)).toEqual(CONFIRMED);
	});

	test("a phone waiting for its yes stays open, and is confirmed, when the burned inputs are not its own", async () => {
		const call = await cardCall({ country: "CA" });
		c = call;
		// The number the model saved is one the caller never keyed: no input holds it.
		call.next(saves({ phone: PHONE_SPOKEN }));
		await call.give(speak("the number on file is the right one"));
		await call.give(key(`1${CARD.slice(0, 11)}#`));
		await call.give(key(`${CARD.slice(11)}#`));
		expect(
			revealed(await call.give(speak("are you still there please")), PHONE),
		).toBe(PHONE.length);
		await call.give(speak("yes"));
		expect(await phones(call.h.db)).toEqual(CONFIRMED);
	});

	test("a phone whose own input burned by chance can be confirmed, at once or given again", async () => {
		const call = await cardCall({ country: "CA" });
		c = call;
		call.next(saves({ phone: PHONE_SPOKEN }));
		expect(BARE).not.toMatch(PHONE_WORDS);
		await call.give(speak(BARE));
		await call.give(key(`${chanceKeys([BARE])}#`));
		await call.give(speak("yes"));
		if ((await phones(call.h.db)).length === 0) {
			call.next(saves({ phone: PHONE_SPOKEN }));
			await call.give(speak(GIVEN));
			await call.give(speak("yes"));
		}
		expect(await phones(call.h.db)).toEqual(CONFIRMED);
	});

	test("a filler with a number in it loses no phone that is no card's", async () => {
		const call = await cardCall({ country: "CA" });
		c = call;
		call.next(saves({ phone: PHONE_SPOKEN }));
		await call.give(speak(GIVEN));
		await call.give(speak("one moment please"));
		await call.give(speak("I have 2 decks"));
		await call.give(speak("yes"));
		expect(await phones(call.h.db)).toEqual(CONFIRMED);
	});
});
