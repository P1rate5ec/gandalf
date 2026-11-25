// N-1 (re-check of 2026-11-25, High). The first part of a card is proposed as the caller's phone
// number; the rest of the card follows. Once the card is whole the proposal is a card's: code never
// says it again, no answer confirms it, and no row, request or record keeps it. What must go on
// working is in the last group.
import { afterEach, describe, expect, test } from "vitest";
import { LINES } from "../../../src/receptionist/lines.js";
import type { CallerInput } from "../../../src/receptionist/types.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import {
	actionsOf,
	CARD,
	CARD_LIKE_A_PHONE,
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
	tableLeaks,
} from "./card_parts_support.js";

let c: CardCall | undefined;
afterEach(async () => {
	await c?.close();
	c = undefined;
});

interface Way {
	name: string;
	card: string;
	country?: string;
	/** The first part as the caller gives it, and as the model passes it on. */
	first: CallerInput;
	phone: string;
	rest: CallerInput;
}

const FIRST = CARD.slice(0, 12);
const REST = CARD.slice(12);
const spaced = (digits: string) => digits.replace(/(.{4})(?=.)/g, "$1 ");

const WAYS: Way[] = [
	{
		name: "said then keyed, no country",
		card: CARD,
		first: speak(spaced(FIRST)),
		phone: FIRST,
		rest: key(REST),
	},
	{
		name: "keyed then keyed, no country",
		card: CARD,
		first: key(FIRST),
		phone: FIRST,
		rest: key(`${REST}#`),
	},
	{
		name: "said then said, no country",
		card: CARD,
		first: speak(`it's ${spaced(FIRST)}`),
		phone: FIRST,
		rest: speak(REST),
	},
	{
		name: "ten digits that are a valid number, then keyed, a default country",
		card: CARD_LIKE_A_PHONE,
		country: "CA",
		first: key(CARD_LIKE_A_PHONE.slice(0, 10)),
		phone: CARD_LIKE_A_PHONE.slice(0, 10),
		rest: key(CARD_LIKE_A_PHONE.slice(10)),
	},
	{
		name: "said then keyed with the expiry after it (N-3 in the model's conversation)",
		card: CARD,
		first: speak(spaced(FIRST)),
		phone: FIRST,
		rest: key(`${REST}1228#`),
	},
];

/** The first part is proposed as the phone and read back, heard in full. */
async function proposed(way: Way, simulated = true): Promise<CardCall> {
	const call = await cardCall({
		simulated,
		...(way.country === undefined ? {} : { country: way.country }),
	});
	c = call;
	call.next(saves({ phone: way.phone }));
	const heard = await call.give(way.first);
	// The path under test ran: the part was read back and waits for a yes.
	expect(revealed(heard, way.card)).toBeGreaterThanOrEqual(way.phone.length);
	expect((await actionsOf(call.h.db)).map((a) => a.status)).toEqual([
		"proposed",
	]);
	return call;
}

describe("the first part of a card, proposed as the phone, once the rest is given", () => {
	for (const way of WAYS) {
		test(`${way.name}: code never says the digits again`, async () => {
			const call = await proposed(way);
			const words = [await call.give(way.rest)];
			words.push(await call.give(speak("are you still there please")));
			words.push(await call.give(speak("what happens now then")));
			for (const said of words)
				expect(revealed(said, way.card), said).toBeLessThan(LEAK);
		});

		test(`${way.name}: a yes at once, or after one more turn, confirms no card digits`, async () => {
			for (const between of [[], [speak("are you still there please")]]) {
				const call = await proposed(way);
				await call.give(way.rest);
				for (const input of between) await call.give(input);
				await call.give(speak("yes"));
				await call.give(key("1"));
				const kept = await phones(call.h.db);
				expect
					.soft(revealed(JSON.stringify(kept), way.card), JSON.stringify(kept))
					.toBeLessThan(LEAK);
				expect
					.soft((await actionsOf(call.h.db)).map((a) => a.status))
					.not.toContain("confirmed");
				await call.close();
			}
		});

		test(`${way.name}: hanging up stores no card digits as an unverified phone`, async () => {
			const call = await proposed(way);
			await call.give(way.rest);
			await call.session.end("caller_hangup");
			const kept = await phones(call.h.db);
			expect(
				revealed(JSON.stringify(kept), way.card),
				JSON.stringify(kept),
			).toBeLessThan(LEAK);
		});

		test(`${way.name}: no table, spool record or log line keeps the digits`, async () => {
			const call = await proposed(way);
			await call.give(way.rest);
			await call.give(speak("are you still there please"));
			await call.session.end("caller_hangup");
			expect(await call.leaks(way.card)).toEqual({});
		});

		test(`${way.name}: no later model request holds the digits, tool calls and results included`, async () => {
			const call = await proposed(way);
			const whole = call.mark();
			await call.give(way.rest);
			await call.give(speak("please have someone call me"));
			await call.give(speak("what happens now then"));
			expect.soft(call.requestLeak(whole, way.card)).toBeLessThan(LEAK);
			expect(call.mark().model).toBeGreaterThan(whole.model);
		});
	}

	test("the proposal is open when the database goes down; the rest is keyed; the spool import stores no card digits", async () => {
		const way = WAYS[1] as Way;
		const call = await proposed(way, false);
		call.h.outage.goDown();
		await call.give(way.rest);
		await call.session.end("caller_hangup");
		expect(call.h.spool.records).toHaveLength(1);
		call.h.outage.goUp();
		const report = await replaySpool(call.h.spool, call.h.services);
		expect(report).toMatchObject({ imported: 1, failed: [] });
		const kept = await phones(call.h.db);
		expect
			.soft(revealed(JSON.stringify(kept), way.card), JSON.stringify(kept))
			.toBeLessThan(LEAK);
		expect(await tableLeaks(call.h.db, way.card)).toEqual({});
	});

	test("the model repeats the digits in its own words: no later request, row or line holds them", async () => {
		const call = await cardCall();
		c = call;
		call.next({ type: "text_delta", text: `I have ${spaced(FIRST)}.` });
		await call.give(speak(spaced(FIRST)));
		await call.give(key(REST));
		const whole = call.mark();
		await call.give(speak("please have someone call me"));
		await call.session.end("caller_hangup");
		expect(call.requestLeak(whole, CARD)).toBeLessThan(LEAK);
		expect(await call.leaks(CARD)).toEqual({});
	});
});

describe("what goes on working", () => {
	test("a real phone number dictated after a card was withdrawn is read back and confirmed", async () => {
		const way = WAYS[0] as Way;
		const call = await proposed(way);
		await call.give(way.rest);
		call.next(saves({ phone: PHONE_SPOKEN }));
		const heard = await call.give(
			speak(`sorry, my phone number is ${PHONE_SPOKEN}`),
		);
		expect(revealed(heard, PHONE)).toBe(PHONE.length);
		await call.give(speak("yes"));
		expect(await phones(call.h.db)).toEqual([
			{ raw: PHONE, raw_confirmed: true, e164: null, confirmed: false },
		]);
	});

	test("the same with a default country, keyed, after a card that began like a phone number", async () => {
		const way = WAYS[3] as Way;
		const call = await proposed(way);
		await call.give(way.rest);
		call.next(saves({ phone: PHONE }));
		await call.give(key(`${PHONE}#`));
		await call.give(key("1"));
		expect(await phones(call.h.db)).toEqual([
			{ raw: null, raw_confirmed: false, e164: `+1${PHONE}`, confirmed: true },
		]);
	});

	test("a real phone waiting for its yes survives a whole card keyed meanwhile", async () => {
		const call = await cardCall();
		c = call;
		call.next(saves({ phone: PHONE_SPOKEN }));
		await call.give(speak(`my number is ${PHONE_SPOKEN}`));
		expect(await call.give(key(`${CARD}#`))).toContain(
			LINES.no_payment_details,
		);
		expect(
			revealed(await call.give(speak("are you still there please")), PHONE),
		).toBe(PHONE.length);
		await call.give(speak("yes"));
		expect(await phones(call.h.db)).toEqual([
			{ raw: PHONE, raw_confirmed: true, e164: null, confirmed: false },
		]);
		expect(await call.leaks(CARD)).toEqual({});
	});

	test("a name waiting for its yes survives a card keyed in two parts meanwhile", async () => {
		const call = await cardCall();
		c = call;
		call.next(saves({ full_name: "Ana Lima" }));
		await call.give(speak("my name is Ana Lima"));
		await call.give(key(CARD.slice(0, 8)));
		expect(await call.give(key(CARD.slice(8)))).toContain(
			LINES.no_payment_details,
		);
		await call.give(speak("are you still there please"));
		await call.give(speak("yes"));
		expect((await actionsOf(call.h.db)).map((a) => a.status)).toEqual([
			"confirmed",
		]);
		expect(await call.leaks(CARD)).toEqual({});
	});

	test("a real phone confirmed before a card is given in two parts stays confirmed", async () => {
		const call = await cardCall();
		c = call;
		call.next(saves({ phone: PHONE_SPOKEN }));
		await call.give(speak(`my number is ${PHONE_SPOKEN}`));
		await call.give(speak("yes"));
		await call.give(speak(`my card is ${spaced(FIRST)}`));
		await call.give(key(REST));
		await call.session.end("caller_hangup");
		expect(await phones(call.h.db)).toEqual([
			{ raw: PHONE, raw_confirmed: true, e164: null, confirmed: false },
		]);
		expect(await call.leaks(CARD)).toEqual({});
	});
});
