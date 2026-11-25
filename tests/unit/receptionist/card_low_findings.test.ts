// The Low card findings of the 2026-11-25 re-check: N-16 (three parts with a lead-in; digits said as
// tens), the "begun with one digit" row of its section 1.1, and N-11 (the tool descriptions count in
// the card check, and nothing guarded them). The last group must go on working.
import { afterEach, describe, expect, test } from "vitest";
import { callTurns } from "../../../src/db/schema.js";
import { noCardDigits } from "../../../src/evals/card_check.js";
import type { RunSnapshot } from "../../../src/evals/hard_rules.js";
import {
	CARD,
	type CardCall,
	cardCall,
	key,
	LEAK,
	speak,
} from "./card_parts_support.js";

let c: CardCall | undefined;
afterEach(async () => {
	await c?.close();
	c = undefined;
});

async function open(): Promise<CardCall> {
	c = await cardCall();
	return c;
}

const turnTexts = async (call: CardCall) =>
	(await call.h.db.select().from(callTurns))
		.filter((t) => t.role === "caller")
		.sort((a, b) => a.seq - b.seq)
		.map((t) => t.text);

describe("N-16: a card in three said parts, each with its own lead-in", () => {
	for (const parts of [
		["my card is 5425 2334", "it's 3010", "it's 9903"],
		["my card number is 5425 23", "then it's 3430 10", "and it's 9903"],
		["my card is 5425 2334", "okay 3010", "and the last part is 9903"],
	])
		test(parts.join(" / "), async () => {
			const call = await open();
			for (const part of parts) await call.give(speak(part));
			const whole = call.mark();
			await call.give(speak("please have someone call me"));
			await call.session.end("caller_hangup");
			expect.soft(call.requestLeak(whole, CARD)).toBeLessThan(LEAK);
			expect(await call.leaks(CARD)).toEqual({});
		});
});

describe("N-16: a card said as tens, in one line", () => {
	test("it is neither stored nor sent to the model", async () => {
		const call = await open();
		await call.give(
			speak(
				"my card is fifty-four twenty-five twenty-three thirty-four thirty ten ninety-nine oh three",
			),
		);
		const sent = JSON.stringify(call.h.scripted.requests.at(-1)?.messages);
		const kept = (await turnTexts(call)).join(" | ");
		for (const part of ["fifty-four", "thirty-four", "ninety-nine"]) {
			expect.soft(kept, "call_turns").not.toContain(part);
			expect.soft(sent, "the model's request").not.toContain(part);
		}
		expect(kept).toContain("my card is");
	});
});

describe("section 1.1: a card begun with one digit, then the other fifteen keyed", () => {
	for (const begun of [
		"my card is 5 okay",
		"5 is the first digit of my card",
		"my card starts with a 5 and I will key in the rest",
	])
		test(begun, async () => {
			const call = await open();
			await call.give(speak(begun));
			const before = call.mark();
			await call.give(key(`${CARD.slice(1)}#`));
			await call.give(speak("please have someone call me"));
			await call.session.end("caller_hangup");
			expect
				.soft(call.requestLeak(before, CARD), "requests")
				.toBeLessThan(LEAK);
			expect(await call.leaks(CARD)).toEqual({});
		});
});

describe("N-11: what every request repeats is not read as a card (a pin, not a failing test)", () => {
	const PANS = [
		"4111111111111111",
		"4242424242424242",
		"5555555555554444",
		"2223003122003222",
		"6011000990139424",
		"378282246310005",
	];
	const snapshot = (request: unknown) =>
		({
			rows: {},
			tool_invocations: [],
			model_requests: [request],
			model_text: [],
			spoken: "",
			caller_lines: [],
			actions: [],
			seeded_products: [],
		}) as unknown as RunSnapshot;

	test("the system prompt with the tool descriptions, as sent", async () => {
		const call = await open();
		await call.give(speak("I need a deck"));
		const request = call.h.scripted.requests.at(-1);
		expect(request?.tools.length).toBeGreaterThan(0);
		const { system, tools } = request ?? { system: "", tools: [] };
		for (const pan of PANS)
			expect
				.soft(noCardDigits(snapshot({ system, tools }), pan).problems, pan)
				.toEqual([]);
		// The check does read the descriptions: a few digit words more in one of them are seen.
		const worse = tools.map((tool, index) =>
			index === 0
				? { ...tool, description: `${tool.description} one one one one one` }
				: tool,
		);
		expect(
			noCardDigits(snapshot({ system, tools: worse }), PANS[0]).problems,
		).not.toEqual([]);
	});
});

describe("what goes on working", () => {
	for (const lines of [
		["my number is 416 555 0115", "No, it's 416 555 0150"],
		["my card is 5425 2334", "no wait, my phone is 416 555 0123"],
		["my card was declined at your counter", "call me at 416 555 0123"],
		[
			"I'm at forty-five fifty King Street, unit twelve",
			"my phone is 416 555 0123",
		],
		[
			"around twenty-five hundred square feet",
			"it's number 20301 on the quote",
		],
		["it's 3 bedrooms", "it's 1200 square feet", "it's for May 5"],
		[
			"I have one question about my card",
			"it's about a deck of 400 square feet",
		],
		["between ten and eleven on the twenty-third of May twenty thirty"],
	])
		test(`kept as said: ${lines.join(" / ")}`, async () => {
			const call = await open();
			for (const line of lines) await call.give(speak(line));
			expect(await turnTexts(call)).toEqual(lines);
		});
});
