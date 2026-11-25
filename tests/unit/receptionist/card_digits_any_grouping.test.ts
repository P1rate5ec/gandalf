// A payment card given in any grouping: keyed, said, mixed, with pauses, cut in on, in the model's
// conversation and in the code-only ones. No stored row, and no request made once the card is
// complete, holds 9 or more of its digits; a whole entry reaches no request at all. What a request
// may hold before the card is complete is limitation L-14.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import {
	auditEvents,
	callTurns,
	contacts,
	pendingActions,
	tasks,
	toolInvocations,
} from "../../../src/db/schema.js";
import type {
	CallerInput,
	OutputEvent,
} from "../../../src/receptionist/types.js";
import { collect, type Harness, openSession, said } from "./support.js";

/** Published test numbers and one fictional Luhn-valid number; never a real card. */
const PANS = [
	"4111111111111111",
	"5555555555554444",
	"378282246310005",
	"4539148803436467",
];
const MODEL_WINDOW = 9;

let h: Harness;
afterEach(async () => {
	await h.close();
});

let opened = 0;
function newCall(from?: string | null) {
	opened++;
	return h.another({
		provider_call_id: `grouped-${opened}`,
		...(from === undefined ? {} : { from_e164: from }),
	});
}

/** Most consecutive digits of `pan` in `text`, whatever stands between them. */
function revealed(text: string, pan: string): number {
	const digits = text.replace(/\D/g, "");
	let best = 0;
	for (let from = 0; from < pan.length; from++)
		while (
			from + best < pan.length &&
			digits.includes(pan.slice(from, from + best + 1))
		)
			best++;
	return best;
}

const key = (digits: string): CallerInput => ({ kind: "dtmf", digits });
const speak = (text: string): CallerInput => ({ kind: "speech", text });

function cut(pan: string, groups: readonly number[]): string[] {
	const out: string[] = [];
	let at = 0;
	for (const size of groups) {
		out.push(pan.slice(at, at + size));
		at += size;
	}
	return out;
}

/** Every caller message of the requests made from `from` on, one string per request. */
function requestsFrom(from: number): string[] {
	return h.scripted.requests
		.slice(from)
		.map((request) =>
			JSON.stringify(
				request.messages
					.filter((m) => !(m.role === "user" && m.text.startsWith("[context")))
					.map((m) => (m.role === "tool" ? m.content : m.text)),
			),
		);
}

/** Every text the call left in storage, oldest first, per table. */
async function stored(call_id: string): Promise<Record<string, string>> {
	const turns = (await h.db.select().from(callTurns))
		.filter((row) => row.callId === call_id)
		.sort((a, b) => a.seq - b.seq);
	const text = async (rows: Promise<unknown[]>) => JSON.stringify(await rows);
	const people = await h.db.select().from(contacts);
	return {
		call_turns: JSON.stringify(turns.map((row) => row.text)),
		contacts: JSON.stringify(people.map((p) => [p.phoneRaw, p.phoneE164])),
		tasks: JSON.stringify(
			(await h.db.select().from(tasks)).map((t) => [t.title, t.body]),
		),
		tool_invocations: JSON.stringify(
			(await h.db.select().from(toolInvocations)).map((t) => [
				t.args,
				t.result,
			]),
		),
		pending_actions: await text(
			h.db.select({ payload: pendingActions.payload }).from(pendingActions),
		),
		audit_events: JSON.stringify(
			(await h.db.select().from(auditEvents))
				.filter((a) => a.callId === call_id)
				.map((a) => a.data),
		),
	};
}

async function expectStoredClean(call_id: string, pan: string, where: string) {
	for (const [table, text] of Object.entries(await stored(call_id)))
		expect(revealed(text, pan), `${where}: ${table}`).toBeLessThan(
			MODEL_WINDOW,
		);
}

/** mulberry32: the same groupings on every run. */
function seeded(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = Math.imul(state ^ (state >>> 15), state | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
}

type Mode = "keyed" | "said" | "said_first" | "keyed_first" | "paused";
const MODES: readonly Mode[] = [
	"keyed",
	"said",
	"said_first",
	"keyed_first",
	"paused",
];

function inputsOf(mode: Mode, parts: readonly string[]): CallerInput[] {
	return parts.flatMap((part, index): CallerInput[] => {
		if (mode === "keyed") return [key(part)];
		if (mode === "said") return [speak(part)];
		if (mode === "said_first")
			return [index === 0 ? speak(`my card is ${part}`) : key(part)];
		if (mode === "keyed_first") return [index === 0 ? key(part) : speak(part)];
		return index === 0
			? [key(part)]
			: [speak("hold on a second please"), key(part)];
	});
}

describe("a card in any grouping, with the model answering", () => {
	beforeEach(async () => {
		h = await openSession({
			steps: Array.from({ length: 3_000 }, () => ({ events: say("Okay.") })),
		});
	});

	async function give(
		pan: string,
		mode: Mode,
		groups: readonly number[],
		signal?: () => AbortSignal,
	): Promise<void> {
		const where = `${mode} ${groups.join(",")} of ${pan.slice(0, 4)}...`;
		const session = newCall();
		const from = h.scripted.requests.length;
		await collect(session.greet());
		const parts = cut(pan, groups);
		for (const input of inputsOf(mode, parts))
			await collect(session.handleInput(input, signal?.()));
		const last = parts.at(-1) ?? "";
		const given = pan.length - last.length;
		for (const request of requestsFrom(from)) {
			const seen = revealed(request, pan);
			// Never the completing entry; up to 8 given digits are L-14's issuer prefix.
			expect(seen, where).toBeLessThanOrEqual(given);
			if (given < MODEL_WINDOW) expect(seen, where).toBeLessThan(MODEL_WINDOW);
		}
		const complete = h.scripted.requests.length;
		await collect(session.handleInput(speak("please have someone call me")));
		for (const request of requestsFrom(complete))
			expect(revealed(request, pan), `after: ${where}`).toBeLessThan(
				MODEL_WINDOW,
			);
		await session.end("caller_hangup");
		await expectStoredClean(session.callId, pan, where);
	}

	test("fixed groupings, every way of giving them", async () => {
		const groupings = [
			[16],
			[8, 8],
			[4, 12],
			[12, 4],
			[10, 6],
			[6, 10],
			[4, 4, 4, 4],
			[8, 4, 4],
			[15, 1],
			[1, 15],
			[2, 14],
		];
		const pan = PANS[3] as string;
		for (const groups of groupings)
			for (const mode of MODES) await give(pan, mode, groups);
	}, 300_000);

	test("seeded random groupings of two to four entries, every test number", async () => {
		const random = seeded(20_301);
		for (let round = 0; round < 40; round++) {
			const pan = PANS[round % PANS.length] as string;
			const count = 2 + Math.floor(random() * 3);
			const cuts = new Set<number>();
			while (cuts.size < count - 1)
				cuts.add(1 + Math.floor(random() * (pan.length - 1)));
			const edges = [0, ...[...cuts].sort((a, b) => a - b), pan.length];
			const groups = edges.slice(1).map((edge, i) => edge - (edges[i] ?? 0));
			const mode = MODES[Math.floor(random() * MODES.length)] as Mode;
			await give(pan, mode, groups);
		}
	}, 300_000);

	test("cut in on: each entry's turn is aborted before its answer, and the words kept are clean", async () => {
		const aborted = () => AbortSignal.abort(new Error("cut in"));
		for (const groups of [[16], [8, 8], [4, 4, 4, 4]])
			for (const mode of MODES)
				await give(PANS[3] as string, mode, groups, aborted);
	}, 300_000);

	test("a whole keyed card: the refusal is spoken by code and no request holds any of it", async () => {
		for (const pan of PANS) {
			const session = newCall();
			await collect(session.greet());
			const from = h.scripted.requests.length;
			const events = await collect(session.handleInput(key(`${pan}#`)));
			expect(h.scripted.requests.length).toBe(from);
			expect(said(events).join(" ")).toContain("can't take payment details");
			await collect(session.handleInput(speak("please call me about it")));
			for (const request of requestsFrom(from))
				expect(revealed(request, pan)).toBeLessThan(4);
		}
	});
});

describe("keyed where the code asks for a phone number", () => {
	const keys = (events: OutputEvent[]): number[] =>
		events.flatMap((e) =>
			e.type === "action" && e.action.kind === "collect_dtmf"
				? [e.action.max_digits]
				: [],
		);

	test("another language, no caller ID: the keypad is asked for enough keys to see a whole card", async () => {
		h = await openSession({ from: null });
		const session = newCall(null);
		await collect(session.greet());
		const asked = keys(
			await collect(session.handleInput(speak("Do you speak Spanish?"))),
		);
		expect(asked).toEqual([19]);
		const pan = PANS[3] as string;
		// As the carrier delivers it: the entry ends at the pound key or at that many keys.
		const events = await collect(
			session.handleInput(key(`${pan}#`.slice(0, asked[0]))),
		);
		expect(said(events).join(" ")).toContain("can't take payment details");
		await session.end("caller_hangup");
		await expectStoredClean(session.callId, pan, "other language, whole");
	});

	test("another language: a first part taken as the number is withdrawn once the rest is keyed", async () => {
		h = await openSession({ from: null });
		for (const groups of [
			[12, 4],
			[10, 6],
			[15, 1],
		]) {
			const pan = PANS[3] as string;
			const session = newCall(null);
			await collect(session.greet());
			await collect(session.handleInput(speak("Do you speak Spanish?")));
			for (const part of cut(pan, groups))
				await collect(session.handleInput(key(part)));
			await session.end("caller_hangup");
			await expectStoredClean(session.callId, pan, `language ${groups}`);
		}
	});

	test("the code-only fallback: the number read back is withdrawn, and neither stored nor taken by a yes", async () => {
		h = await openSession({ from: null, steps: [] });
		for (const groups of [
			[12, 4],
			[10, 6],
			[15, 1],
		]) {
			const pan = PANS[3] as string;
			const session = newCall(null);
			await collect(session.greet());
			// The scripted model has no answer: the call falls back to code.
			await collect(session.handleInput(speak("I need a deck")));
			await collect(session.handleInput(speak("Sam Fictional")));
			for (const part of cut(pan, groups))
				await collect(session.handleInput(key(part)));
			await collect(session.handleInput(speak("yes")));
			await session.end("caller_hangup");
			await expectStoredClean(session.callId, pan, `fallback ${groups}`);
		}
	});

	test("a confirmed phone number, and one keyed after a short number, are kept", async () => {
		h = await openSession({
			from: null,
			config: { locale: { default_country: "CA" } },
		});
		const session = newCall(null);
		await collect(session.greet());
		await collect(session.handleInput(speak("Do you speak Spanish?")));
		await collect(session.handleInput(key("4165550123#")));
		await session.end("caller_hangup");
		const people = await h.db.select().from(contacts);
		expect(people.map((p) => p.phoneE164)).toEqual(["+14165550123"]);
	});
});
