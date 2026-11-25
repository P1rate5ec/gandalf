// S-3 (security review of 2026-11-25, Medium, a regression). Cards of issuers the shape table left
// out (UATP, 15 digits from 1; fleet, 15 digits from 8699) keyed in two parts with no model: the
// second part is answered as a payment card, yet the first is kept as the caller's phone number.
// The base withdrew it and asked again. The UATP numbers are published test numbers. No published
// Voyager test number could be found, so that one is made up: its prefix, 1 to 9, 0 and a check digit.
import { afterEach, describe, expect, test } from "vitest";
import { passesLuhn } from "../../../src/domain/safety/redact_card_numbers.js";
import { LINES } from "../../../src/receptionist/lines.js";
import {
	actionsOf,
	type CardCall,
	cardCall,
	key,
	LEAK,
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

const UATP = "135412345678911";
const CARDS: [string, string][] = [
	["UATP", UATP],
	["a second UATP", "135410014004955"],
	["fleet (Voyager)", "869912345678904"],
];
const WAYS = CARDS.flatMap(([name, pan]) =>
	[10, 11].map((cut): [string, string, string, string] => [
		`${name}, ${cut} digits then the rest`,
		pan,
		pan.slice(0, cut),
		pan.slice(cut),
	]),
);

/** The audit's row ids run 1, 2, 3 ..., as six digits of these numbers do: more than that is a leak. */
async function leaksOf(call: CardCall, pan: string) {
	const { auditEvents = 0, ...rest } = await call.leaks(pan);
	return auditEvents > 6 ? { ...rest, auditEvents } : rest;
}

describe("S-3: a card of a less common issuer, keyed in two parts", () => {
	test("the numbers are whole cards", () => {
		for (const [, pan] of CARDS) expect(passesLuhn(pan), pan).toBe(true);
	});

	test.each(WAYS)(
		"no model, %s: hanging up stores nothing of it",
		async (_, pan, first, rest) => {
			const call = await cardCall({ mode: "fallback" });
			c = call;
			expect(
				revealed(await call.give(key(`${first}#`)), pan),
			).toBeGreaterThanOrEqual(10);
			expect(await call.give(key(`${rest}#`))).toContain(
				LINES.no_payment_details,
			);
			await call.session.end("caller_hangup");
			const kept = JSON.stringify(await phones(call.h.db));
			expect.soft(revealed(kept, pan), kept).toBeLessThan(LEAK);
			expect.soft(await leaksOf(call, pan)).toEqual({});
		},
	);

	test.each(WAYS)(
		"no model, %s: the number is asked again, and the caller's own is kept",
		async (_, pan, first, rest) => {
			const call = await cardCall({ mode: "fallback" });
			c = call;
			await call.give(key(`${first}#`));
			const words = await call.give(key(`${rest}#`));
			expect.soft(revealed(words, pan), words).toBeLessThan(LEAK);
			await call.give(key(`${PHONE}#`));
			await call.give(key("1"));
			await call.session.end("caller_hangup");
			expect
				.soft(await phones(call.h.db))
				.toMatchObject([{ raw: PHONE, e164: null }]);
			expect.soft(await leaksOf(call, pan)).toEqual({});
		},
	);

	test.each(WAYS)(
		"no model, %s: 1 confirms none of it",
		async (_, pan, first, rest) => {
			const call = await cardCall({ mode: "fallback" });
			c = call;
			await call.give(key(`${first}#`));
			await call.give(key(`${rest}#`));
			await call.give(key("1"));
			await call.session.end("caller_hangup");
			const kept = JSON.stringify(await phones(call.h.db));
			expect(revealed(kept, pan), kept).toBeLessThan(LEAK);
		},
	);

	test.each(WAYS)(
		"with the model, %s: no yes confirms it and no row or later request keeps it",
		async (_, pan, first, rest) => {
			const call = await cardCall();
			c = call;
			call.next(saves({ phone: first }));
			expect(
				revealed(await call.give(key(`${first}#`)), pan),
			).toBeGreaterThanOrEqual(10);
			const whole = call.mark();
			await call.give(key(`${rest}#`));
			await call.give(speak("please have someone call me"));
			expect.soft(call.requestLeak(whole, pan)).toBeLessThan(LEAK);
			await call.give(speak("yes"));
			await call.give(key("1"));
			await call.session.end("caller_hangup");
			expect
				.soft((await actionsOf(call.h.db)).map((a) => a.status))
				.not.toContain("confirmed");
			expect.soft(await leaksOf(call, pan)).toEqual({});
		},
	);
});

describe("S-3, what must go on working", () => {
	test("a real number keyed with its 1 in front, and four keys that complete no card, is kept", async () => {
		expect(passesLuhn(`1${PHONE}1234`)).toBe(false);
		const call = await cardCall({ mode: "fallback", country: "CA" });
		c = call;
		await call.give(key(`1${PHONE}#`));
		await call.give(key("1234#"));
		await call.session.end("caller_hangup");
		expect((await phones(call.h.db)).map((p) => p.e164)).toEqual([
			`+1${PHONE}`,
		]);
	});

	test("a number confirmed before such a card is given stays confirmed", async () => {
		const call = await cardCall();
		c = call;
		call.next(saves({ phone: PHONE }));
		await call.give(speak(`my number is ${PHONE}`));
		await call.give(speak("yes"));
		await call.give(speak("my card comes next"));
		await call.give(key(`${UATP.slice(0, 11)}#`));
		await call.give(key(`${UATP.slice(11)}#`));
		await call.session.end("caller_hangup");
		expect(await phones(call.h.db)).toEqual([
			{ raw: PHONE, raw_confirmed: true, e164: null, confirmed: false },
		]);
	});
});
