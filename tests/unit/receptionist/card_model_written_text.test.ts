// S-10 (CD-5; security review of 2026-11-25). Before a card is whole the model writes its first part
// down: in a call-back task, a message for the team, an inquiry or an urgent report. When the rest
// comes the card is withdrawn, from that text too. None of these rows is append-only (only
// audit_events and negotiation_events are, and neither holds the model's words).
import { afterEach, describe, expect, test } from "vitest";
import type { LlmEvent } from "../../../src/adapters/llm/port.js";
import { leads, tasks } from "../../../src/db/schema.js";
import { LINES } from "../../../src/receptionist/lines.js";
import {
	CARD,
	type CardCall,
	cardCall,
	key,
	LEAK,
	PHONE,
	PHONE_SPOKEN,
	revealed,
	saves,
	speak,
	textOf,
} from "./card_parts_support.js";

let c: CardCall | undefined;
afterEach(async () => {
	await c?.close();
	c = undefined;
});

const PART = CARD.slice(0, 12);
const REST = CARD.slice(12);
const GROUPS = "5425 2334 3010";
const SPOKEN = "five four two five, two three three four, three oh one oh";

const tool = (name: string, args: Record<string, unknown>): LlmEvent => ({
	type: "tool_call",
	id: "write-1",
	name,
	arguments: args,
});

interface Writer {
	name: string;
	write(words: string): LlmEvent;
}

const WRITERS: Writer[] = [
	{
		name: "a call-back task",
		write: (words) =>
			tool("request_callback", { reason: `A deck. Caller gave ${words}.` }),
	},
	{
		name: "a call-back task's preferred time",
		write: (words) =>
			tool("request_callback", {
				reason: "A deck",
				preferred_time_text: `after ${words}`,
			}),
	},
	{
		name: "a message for the team",
		write: (words) =>
			tool("record_request", {
				kind: "other_message",
				urgency: "normal",
				reference: "none",
				summary: `A deck. Caller gave ${words}.`,
			}),
	},
	{
		name: "a message's reference",
		write: (words) =>
			tool("record_request", {
				kind: "invoice_question",
				urgency: "normal",
				reference: words,
				summary: "A deck invoice",
			}),
	},
	{
		name: "an inquiry",
		write: (words) =>
			tool("create_lead", {
				kind: "construction",
				job_type: "deck",
				details: `A deck. Caller gave ${words}.`,
			}),
	},
	{
		name: "an inquiry's place",
		write: (words) =>
			tool("create_lead", {
				kind: "construction",
				job_type: "deck",
				details: "A deck",
				location_text: words,
			}),
	},
	{
		name: "an urgent report",
		write: (words) =>
			tool("report_urgent_situation", {
				summary: `A deck fell. Caller gave ${words}.`,
			}),
	},
];

const written = async (call: CardCall): Promise<string> =>
	textOf([
		await call.h.db.select().from(tasks),
		await call.h.db.select().from(leads),
	]);

describe("S-10: what the model wrote before the card was whole", () => {
	for (const writer of WRITERS)
		for (const [form, words, digits] of [
			["grouped", GROUPS, true],
			["as said", SPOKEN, false],
		] as const)
			test(`${writer.name}, ${form}: withdrawn when the rest is given`, async () => {
				const call = await cardCall();
				c = call;
				call.next(writer.write(words));
				await call.give(speak(`my card is ${GROUPS}`));
				const before = await written(call);
				// The path under test ran: the words were stored.
				expect(
					digits
						? revealed(before, CARD) >= PART.length
						: before.includes(words),
					before,
				).toBe(true);
				const whole = call.mark();
				expect(await call.give(key(`${REST}#`))).toContain(
					LINES.no_payment_details,
				);
				await call.give(speak("what happens now then"));
				const after = await written(call);
				expect.soft(revealed(after, CARD), after).toBeLessThan(LEAK);
				expect.soft(after).not.toContain(words);
				// The row itself, and the rest of what it says, stays.
				expect.soft(after.toLowerCase()).toContain("deck");
				expect.soft(call.requestLeak(whole, CARD)).toBeLessThan(LEAK);
				await call.session.end("caller_hangup");
				expect.soft(await call.leaks(CARD)).toEqual({});
			});
});

describe("S-10, what must go on working", () => {
	test("the caller's own number and other figures in the same texts stay", async () => {
		const call = await cardCall();
		c = call;
		call.next(
			tool("request_callback", {
				reason: `Call ${PHONE_SPOKEN} about order 20417, a deck of 12 by 16 feet.`,
			}),
		);
		await call.give(speak(`my number is ${PHONE_SPOKEN}, order 20417`));
		await call.give(speak(`my card is ${GROUPS}`));
		await call.give(key(`${REST}#`));
		await call.session.end("caller_hangup");
		const after = await written(call);
		expect(after).toContain(
			`Call ${PHONE_SPOKEN} about order 20417, a deck of 12 by 16 feet.`,
		);
		expect(await call.leaks(CARD)).toEqual({});
	});

	test("what the model writes after the card was withdrawn is stored", async () => {
		const call = await cardCall();
		c = call;
		await call.give(speak(`my card is ${GROUPS}`));
		await call.give(key(`${REST}#`));
		call.next(
			tool("request_callback", { reason: `A deck, call ${PHONE_SPOKEN}` }),
			saves({ phone: PHONE_SPOKEN }),
		);
		await call.give(speak(`sorry, my number is ${PHONE_SPOKEN}`));
		await call.session.end("caller_hangup");
		const after = await written(call);
		expect(after).toContain(`A deck, call ${PHONE_SPOKEN}`);
		expect(revealed(after, PHONE)).toBe(PHONE.length);
	});
});
