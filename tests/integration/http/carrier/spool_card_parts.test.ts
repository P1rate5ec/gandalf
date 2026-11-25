// N-4 (re-check of 2026-11-25, Medium): the carrier's own spool, over the signed HTTP routes and the
// relay's socket, with the brain lost in the middle; then the same record through the spool import.
// A card in parts is in no record, log line or row; a count of keys is never read as digits. What
// must go on working is in the last group.
import { afterEach, describe, expect, test } from "vitest";
import { calls, callTurns } from "../../../../src/db/schema.js";
import { BrainError } from "../../../../src/http/carrier/brain.js";
import { replaySpool } from "../../../../src/services/spool_replay.js";
import { until } from "../../../support/until.js";
import {
	LEAK,
	revealed,
	tableLeaks,
	textOf,
} from "../../../unit/receptionist/card_parts_support.js";
import { createTestDeps, type TestDeps } from "../../services/support.js";
import { type Carrier, end, say, startCarrier } from "./fake_carrier.js";

/** Published test numbers; never a real card. */
const CARD = "5425233430109903";
const OTHER_CARD = "6011000990139424";

let c: Carrier;
let deps: TestDeps | undefined;
afterEach(async () => {
	await c?.close();
	await deps?.close();
	deps = undefined;
});

type Step = { say: string; reply?: string } | { keys: string };

/** The caller does `steps`; the brain is lost at the last one; the record that was spooled. */
async function lostAfter(steps: readonly Step[]) {
	c = await startCarrier();
	c.brain.turns.push([say("Hello.", "g"), end("g")]);
	const { socket } = await c.call();
	await until(() => socket.finished() === 1);
	await c.timer.advance(5_000);
	for (const [index, step] of steps.entries()) {
		const last = index === steps.length - 1;
		const id = `t${index}`;
		c.brain.turns.push(
			last
				? new BrainError("unreachable", "no_answer")
				: [say(("reply" in step && step.reply) || "Okay.", id), end(id)],
		);
		const inputs = c.brain.of("input").length;
		const spokenTurns = socket.finished();
		if ("say" in step) socket.prompt(step.say);
		else {
			for (const digit of step.keys) socket.key(digit);
			if (!/#$/.test(step.keys)) {
				// No hash: the entry ends at the pause after the last key.
				const before = c.logs("relay_error").length;
				socket.send({ type: "error", description: "a marker" });
				await until(() => c.logs("relay_error").length > before);
				await c.timer.advance(5_000);
			}
		}
		await until(() => c.brain.of("input").length === inputs + 1);
		if (!last) {
			await until(() => socket.finished() === spokenTurns + 1);
			await c.timer.advance(5_000);
		}
	}
	await until(() => c.spooled.length === 1);
	const record = c.spooled[0];
	if (record === undefined) throw new Error("nothing was spooled");
	return record;
}

/** The record as the office imports it: every row of the database. */
async function imported(record: Awaited<ReturnType<typeof lostAfter>>) {
	const made = await createTestDeps({});
	deps = made;
	const report = await replaySpool(
		{
			append: async () => undefined,
			readPending: async () => ({ records: [record], corrupt_lines: [] }),
			markReplayed: async () => undefined,
		},
		made,
	);
	expect(report).toMatchObject({ imported: 1, failed: [] });
	return made;
}

const callerWords = (record: Awaited<ReturnType<typeof lostAfter>>) =>
	record.turns.filter((t) => t.role === "caller").map((t) => t.text);

interface Given {
	name: string;
	card: string;
	steps: Step[];
}

const CARDS: Given[] = [
	{
		name: "(a) halves with a keypad entry of no digits between them",
		card: OTHER_CARD,
		steps: [
			{ say: "my card is 60110009" },
			{ keys: "*#" },
			{ say: "90139424" },
		],
	},
	{
		name: "(b) twelve said, four keyed and a hash",
		card: CARD,
		steps: [
			{ say: "my card is 542523343010", reply: "I heard 5425 2334 3010." },
			{ keys: "9903#" },
		],
	},
	{
		name: "(b) twelve said, four keyed, no hash",
		card: CARD,
		steps: [{ say: "my card is 5425 2334 3010" }, { keys: "9903" }],
	},
	{
		name: "(b) fifteen said, one keyed",
		card: CARD,
		steps: [{ say: "my card is 5425 2334 3010 990" }, { keys: "3" }],
	},
	{
		name: "(b) twelve said, the last four and the expiry keyed",
		card: CARD,
		steps: [{ say: "my card is 5425 2334 3010" }, { keys: "99031228#" }],
	},
	{
		name: "(b) four keyed, twelve said",
		card: CARD,
		steps: [{ keys: "5425#" }, { say: "2334 3010 9903" }],
	},
	{
		name: "(c) two said halves, each with its lead-in",
		card: CARD,
		steps: [
			{ say: "my card is 5425 2334", reply: "I heard 5425 2334." },
			{ say: "the rest is 3010 9903" },
		],
	},
];

describe("the carrier's spool holds no part of a card", () => {
	for (const { name, card, steps } of CARDS)
		test(name, async () => {
			const record = await lostAfter(steps);
			expect(record.reason).toBe("brain_unreachable");
			expect
				.soft(revealed(textOf(record.turns), card), textOf(record.turns))
				.toBeLessThan(LEAK);
			expect.soft(revealed(textOf(c.logged), card), "log").toBeLessThan(LEAK);
			const made = await imported(record);
			expect(await tableLeaks(made.db, card)).toEqual({});
		});
});

describe("a count of keys is not digits", () => {
	for (const [spoken, presses] of [
		// With a 1 read from each "[keypad: 1 keys]" these phone numbers become Luhn-valid runs.
		["you can call me at 416 555 0107", ["#", "#", "#"]],
		["my number is 416 555 0112", ["#", "#", "#"]],
		["my number is 416 555 0145", ["#", "#", "#"]],
	] as const)
		test(`"${spoken}" and ${presses.length} keypad entries: the number stays, for the call back`, async () => {
			const record = await lostAfter([
				{ say: spoken },
				...presses.map((keys) => ({ keys })),
				{ say: "thank you" },
			]);
			expect(callerWords(record)[0]).toBe(spoken);
			const made = await imported(record);
			const rows = await made.db.select().from(callTurns);
			expect(rows.map((r) => r.text)).toContain(spoken);
		});
});

describe("what goes on working", () => {
	for (const lines of [
		["call me at 416 555 0123", "my job number is 20301"],
		["my number is 416 555 0115", "No, it's 416 555 0150"],
		["my card is 5425 2334", "no wait, my phone is 416 555 0123"],
	])
		test(`kept as said: ${lines.join(" / ")}`, async () => {
			const record = await lostAfter(lines.map((line) => ({ say: line })));
			expect(callerWords(record)).toEqual(lines);
		});

	test("a genuine phone said, then a whole card keyed: the phone stays, the keys are on no disk", async () => {
		const record = await lostAfter([
			{ say: "call me at 416 555 0123" },
			{ keys: `${CARD}#` },
		]);
		expect(callerWords(record)[0]).toBe("call me at 416 555 0123");
		expect(revealed(textOf(record), CARD)).toBeLessThan(LEAK);
	});

	test("a genuine phone keyed is never written by the carrier, and the caller's line is kept for the call back", async () => {
		const record = await lostAfter([
			{ say: "I need a deck, here is my number" },
			{ keys: "4165550123#" },
		]);
		expect(callerWords(record)[0]).toBe("I need a deck, here is my number");
		expect(revealed(textOf(record.turns), "4165550123")).toBeLessThan(LEAK);
		const made = await imported(record);
		const rows = await made.db.select().from(calls);
		expect(rows.map((r) => r.fromE164)).toEqual(["+14165550147"]);
	});
});
