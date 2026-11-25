// N-3 and N-5 (re-check of 2026-11-25, Medium): a card keyed where code asks for a phone number. N-3:
// the last entry holds more keys than the card needs, so the first entry stays as the phone. N-5:
// entries of one to three digits that end in "#" never start the card buffer. Entries are as the
// carrier delivers them: "#" stays in them (src/http/carrier/keypad.ts).
import { afterEach, describe, expect, test } from "vitest";
import { LINES } from "../../../src/receptionist/lines.js";
import {
	actionsOf,
	CARD,
	CARD_LIKE_A_PHONE,
	type CardCall,
	cardCall,
	key,
	LEAK,
	LONG_CARD,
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

interface Keyed {
	name: string;
	card: string;
	country?: string;
	entries: string[];
}

const WITH_EXTRA: Keyed[] = [
	{
		name: "twelve digits, then the last four and the expiry",
		card: CARD,
		entries: ["542523343010#", "99031228#"],
	},
	{
		name: "twelve digits, then the last four and one more key",
		card: CARD,
		entries: ["542523343010#", "99031#"],
	},
	{
		name: "eight, four, then the last four and the expiry",
		card: CARD,
		entries: ["54252334#", "3010#", "99031228#"],
	},
	{
		name: "ten digits that are a valid number, then the rest and the expiry",
		card: CARD_LIKE_A_PHONE,
		country: "CA",
		entries: ["4012888888#", "8818811228#"],
	},
	{
		name: "a 19-digit card, sixteen and three (the candidate is cut to fifteen)",
		card: LONG_CARD,
		entries: ["6304939304310009#", "610#"],
	},
];

const open = async (mode: "model" | "fallback", country?: string) => {
	c = await cardCall({ mode, ...(country === undefined ? {} : { country }) });
	return c;
};

async function expectNoPhone(call: CardCall, card: string): Promise<void> {
	const kept = await phones(call.h.db);
	expect
		.soft(revealed(JSON.stringify(kept), card), JSON.stringify(kept))
		.toBeLessThan(LEAK);
}

describe("N-3: a last entry with extra keys, in the code-only fallback", () => {
	for (const { name, card, country, entries } of WITH_EXTRA)
		for (const answer of ["1#", "yes"])
			test(`${name}; "${answer}": no part is the phone, confirmed or not`, async () => {
				const call = await open("fallback", country);
				let words = "";
				for (const entry of entries) words = await call.give(key(entry));
				expect(words).toContain(LINES.no_payment_details);
				expect.soft(revealed(words, card), words).toBeLessThan(LEAK);
				await call.give(answer === "yes" ? speak("yes") : key(answer));
				await call.session.end("caller_hangup");
				await expectNoPhone(call, card);
				expect(await call.leaks(card)).toEqual({});
			});
});

describe("N-3: a last entry with extra keys, after the other-language line", () => {
	for (const { name, card, country, entries } of WITH_EXTRA.slice(0, 4))
		test(`${name}: the number taken is withdrawn`, async () => {
			const call = await open("model", country);
			await call.give(speak("Do you speak Spanish?"));
			for (const entry of entries) await call.give(key(entry));
			await call.session.end("caller_hangup");
			await expectNoPhone(call, card);
			expect(await call.leaks(card)).toEqual({});
		});
});

const SHORT: Keyed[] = [
	{
		name: "one digit, then fifteen",
		card: CARD,
		entries: ["5#", "425233430109903#"],
	},
	{
		name: "threes, a hash after each",
		card: CARD,
		entries: ["542#", "523#", "343#", "010#", "990#", "3#"],
	},
	{
		name: "two digits and a star, then fourteen and a star",
		card: CARD,
		entries: ["54*", "25233430109903*"],
	},
	{
		name: "one digit at a time, a hash after each",
		card: CARD,
		entries: [...CARD].map((digit) => `${digit}#`),
	},
];

describe("N-5: entries of one to three digits ended by the hash key", () => {
	for (const { name, card, entries } of SHORT) {
		test(`${name}, with the model: the last entry is refused by code and reaches no request`, async () => {
			const call = await open("model");
			for (const entry of entries.slice(0, -1)) await call.give(key(entry));
			const before = call.mark();
			const words = await call.give(key(entries.at(-1) ?? ""));
			expect.soft(words).toContain(LINES.no_payment_details);
			expect
				.soft(call.mark().model, "requests for the last entry")
				.toBe(before.model);
			await call.give(speak("please have someone call me"));
			expect
				.soft(call.requestLeak(before, card), "later requests")
				.toBeLessThan(LEAK);
			await call.session.end("caller_hangup");
			expect(await call.leaks(card)).toEqual({});
		});
	}

	for (const { name, card, entries } of SHORT.slice(0, 3))
		test(`${name}, in the code-only fallback: never the phone, in no row`, async () => {
			const call = await open("fallback");
			let words = "";
			for (const entry of entries) words = await call.give(key(entry));
			expect.soft(words).toContain(LINES.no_payment_details);
			await call.give(key("1#"));
			await call.session.end("caller_hangup");
			await expectNoPhone(call, card);
			expect(await call.leaks(card)).toEqual({});
		});

	test("one digit, then fifteen, at the other-language line: not taken as the number, in no row", async () => {
		const call = await open("model");
		await call.give(speak("Do you speak Spanish?"));
		for (const entry of ["5#", "425233430109903#"]) await call.give(key(entry));
		await call.session.end("caller_hangup");
		await expectNoPhone(call, CARD);
		expect(await call.leaks(CARD)).toEqual({});
	});
});

describe("what goes on working", () => {
	const RAW = {
		raw: PHONE,
		raw_confirmed: false,
		e164: null,
		confirmed: false,
	};
	const E164 = {
		raw: null,
		raw_confirmed: false,
		e164: `+1${PHONE}`,
		confirmed: true,
	};

	test("the fallback keeps a genuine phone, keyed with and without a hash, extra keys around it", async () => {
		for (const entries of [
			[`${PHONE}#`, "1#"],
			[PHONE, "1"],
			["#", `${PHONE}#`, "#", "1#"],
			["3#", "9#", `${PHONE}#`, "1#"],
			["416555#", `${PHONE}#`, "1#"],
		]) {
			const call = await open("fallback", "CA");
			for (const entry of entries) await call.give(key(entry));
			await call.session.end("caller_hangup");
			expect.soft(await phones(call.h.db), entries.join(" ")).toEqual([E164]);
			await call.close();
		}
	});

	test("the fallback keeps a genuine phone when a whole card is keyed before its yes", async () => {
		const call = await open("fallback", "CA");
		await call.give(key(`${PHONE}#`));
		await call.give(key(`${CARD}#`));
		await call.give(key("1#"));
		await call.session.end("caller_hangup");
		expect(await phones(call.h.db)).toEqual([E164]);
		expect(await call.leaks(CARD)).toEqual({});
	});

	test("the fallback takes a genuine phone, keyed or said, after a card in parts was withdrawn", async () => {
		for (const input of [key(`${PHONE}#`), speak(`it's ${PHONE_SPOKEN}`)]) {
			const call = await open("fallback", "CA");
			// Whole entries: the withdrawal that works today.
			await call.give(key("542523343010#"));
			await call.give(key("9903#"));
			await call.give(input);
			await call.give(key("1#"));
			await call.session.end("caller_hangup");
			expect.soft(await phones(call.h.db)).toEqual([E164]);
			expect.soft(await call.leaks(CARD)).toEqual({});
			await call.close();
		}
	});

	test("the other-language line keeps a genuine phone, keyed with a hash, after stray keys", async () => {
		for (const entries of [
			[`${PHONE}#`],
			["#", `${PHONE}#`],
			["3#", `${PHONE}#`],
		]) {
			const call = await open("model");
			await call.give(speak("Do you speak Spanish?"));
			for (const entry of entries) await call.give(key(entry));
			await call.session.end("caller_hangup");
			expect.soft(await phones(call.h.db), entries.join(" ")).toEqual([RAW]);
			await call.close();
		}
	});

	test("a hash after 1 or 2 still answers a read-back, and menu keys never remove a phone number", async () => {
		for (const [press, status] of [
			["1#", "confirmed"],
			["2#", "declined"],
		] as const) {
			const call = await open("model");
			await call.give(key("3#"));
			await call.give(key("9#"));
			call.next(saves({ phone: PHONE_SPOKEN }));
			await call.give(speak(`my number is ${PHONE_SPOKEN}`));
			await call.give(key(press));
			expect
				.soft((await actionsOf(call.h.db)).map((a) => a.status))
				.toEqual([status]);
			const turns = await call.leaks(PHONE);
			expect.soft(turns.callTurns, "the words stay").toBe(PHONE.length);
			await call.close();
		}
	});
});
