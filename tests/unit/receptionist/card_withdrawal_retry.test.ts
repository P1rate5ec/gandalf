// The surviving mutations of the security review of 2026-11-25 (S-7), pins that pass today. (1) The
// shape of a card: a Luhn-valid run that no issuer gives out names no card, and 13 digits inside
// longer input never do. (2) A withdrawal that storage refuses stays owed: it is made at the next
// input, or at the end of the call before anything is stored from it.
import { afterEach, describe, expect, test } from "vitest";
import { isCardShaped } from "../../../src/domain/safety/card_brands.js";
import { CardScreen } from "../../../src/domain/safety/index.js";
import { passesLuhn } from "../../../src/domain/safety/redact_card_numbers.js";
import {
	actionsOf,
	CARD,
	type CardCall,
	cardCall,
	key,
	LEAK,
	LONG_CARD,
	PHONE,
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

/** The digits of `base` and the check digit that makes them pass Luhn. */
function checked(base: string): string {
	for (let d = 0; d <= 9; d++)
		if (passesLuhn(`${base}${d}`)) return `${base}${d}`;
	throw new Error("no check digit");
}

describe("S-7, the shape of a card is its issuer's, not Luhn alone", () => {
	test.each([
		"4222222222222",
		"4012888888881881",
		CARD,
		"2223003122003222",
		"6011000990139424",
		"378282246310005",
		"30569309025904",
		"3530111333300000",
		LONG_CARD,
	])("%s is a card", (pan) => {
		expect(isCardShaped(pan)).toBe(true);
	});

	test.each([
		// A phone and what follows it, with a check digit that happens to fit.
		checked(`${PHONE}100`),
		checked(`${PHONE}1000`),
		checked(`${PHONE}1000000`),
		// Prefixes nobody issues payment cards with, at a card's length.
		checked("900555012310000"),
		checked("778555012310000"),
		checked("000000000000000"),
		// An issuer's prefix at a length it is not issued with.
		checked("54252334301099"),
		checked("3782822463100050"),
		checked("22230031220032"),
	])("%s passes Luhn and is no card", (digits) => {
		expect(passesLuhn(digits)).toBe(true);
		expect(isCardShaped(digits)).toBe(false);
	});

	test("digits of no card's shape are redacted, and name nothing to withdraw", () => {
		const screen = new CardScreen();
		const out = screen.push(0, checked("900555012310000"), "keypad");
		expect(out.text).not.toContain("900555");
		expect(out.cards).toEqual([]);
	});

	test("no four keys after a Visa-like phone number name a card (13 digits are too few)", () => {
		const named: string[] = [];
		let fits = 0;
		for (let n = 0; n <= 9_999; n++) {
			const four = String(n).padStart(4, "0");
			if (isCardShaped(`${PHONE}${four.slice(0, 3)}`)) fits++;
			const screen = new CardScreen();
			screen.push(0, `${PHONE}#`, "keypad");
			if (screen.push(1, `${four}#`, "keypad").cards.length > 0)
				named.push(four);
		}
		// The first 13 of the 14 digits are a Visa's in one entry of ten.
		expect(fits).toBe(1_000);
		expect(named).toEqual([]);
	}, 300_000);
});

/** From now on the next `times` transactions fail, with an error that is no outage. */
function refuse(call: CardCall, times: number): () => number {
	let left = times;
	const { services } = call.h;
	const real = services.db;
	const db = new Proxy(real, {
		get(target, property, receiver) {
			if (property === "transaction" && left > 0)
				return () => {
					left--;
					return Promise.reject(new Error("simulated: the write was refused"));
				};
			const value: unknown = Reflect.get(target, property, receiver);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	Object.assign(services, { db });
	return () => left;
}

const FIRST = CARD.slice(0, 12);
const REST = CARD.slice(12);

async function proposed(): Promise<CardCall> {
	const call = await cardCall();
	c = call;
	call.next(saves({ phone: FIRST }));
	expect(revealed(await call.give(key(FIRST)), CARD)).toBe(FIRST.length);
	return call;
}

describe("S-7, a withdrawal that storage refuses stays owed", () => {
	test("it is made at the next input", async () => {
		const call = await proposed();
		const left = refuse(call, 1);
		await expect(call.give(key(REST))).rejects.toThrow("refused");
		expect(left()).toBe(0);
		// Refused: the rows are as they were.
		expect((await actionsOf(call.h.db)).map((a) => a.status)).toEqual([
			"proposed",
		]);
		const words = await call.give(speak("are you still there please"));
		expect(revealed(words, CARD)).toBeLessThan(LEAK);
		expect((await actionsOf(call.h.db)).map((a) => a.status)).not.toContain(
			"proposed",
		);
		expect(await call.leaks(CARD)).toEqual({});
	});

	test("refused twice, it is made at the input after", async () => {
		const call = await proposed();
		const left = refuse(call, 2);
		await expect(call.give(key(REST))).rejects.toThrow("refused");
		await expect(call.give(speak("hello there please"))).rejects.toThrow(
			"refused",
		);
		expect(left()).toBe(0);
		await call.give(speak("are you still there please"));
		expect(await call.leaks(CARD)).toEqual({});
	});

	test("the caller hangs up: it is made at the end, before the number is stored", async () => {
		const call = await proposed();
		const left = refuse(call, 1);
		await expect(call.give(key(REST))).rejects.toThrow("refused");
		expect(left()).toBe(0);
		await call.session.end("caller_hangup");
		expect((await actionsOf(call.h.db)).map((a) => a.status)).not.toContain(
			"proposed",
		);
		const kept = JSON.stringify(await phones(call.h.db));
		expect(revealed(kept, CARD), kept).toBeLessThan(LEAK);
		expect(await call.leaks(CARD)).toEqual({});
	});

	test("two cards, each refused once: both are withdrawn at the end", async () => {
		const call = await proposed();
		const left = refuse(call, 2);
		await expect(call.give(key(REST))).rejects.toThrow("refused");
		await expect(call.give(key("4012888888881881"))).rejects.toThrow("refused");
		expect(left()).toBe(0);
		await call.session.end("caller_hangup");
		expect(await call.leaks(CARD)).toEqual({});
		expect(await call.leaks("4012888888881881")).toEqual({});
	});
});
