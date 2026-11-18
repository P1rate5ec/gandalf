// Sweep A, fix round 1, ruling G1 (review finding SAR-1, Medium). Each field of a tool-call
// event is read exactly once. `toolCallOf` (src/receptionist/model_tool_call.ts) reads `name`
// and `id` twice today (a `typeof` check, then the value), so a port whose event has a getter
// that answers a string first and a trapped Proxy second passes the check and puts the Proxy
// into the loop as a "string"; the next round's `history.snapshot()` (a structuredClone) then
// throws. Ruling: the turn does not throw; the getter was read exactly once; the model's next
// answer is spoken; nothing the second value carries reaches an audit row, the history or a
// spool record; `snapshot()` works. `arguments` is read once today: its three tests are pins.
//
// Coordinator's second ruling (2026-11-17): `type` is read once too. An event whose `type` is a
// getter answering its true type first and another type after is handled as its first answer
// says, with one read and no throw. The loop reads `type` up to twice today
// (src/receptionist/dialogue_loop.ts, `text_delta` then `tool_call`): a tool-call event is red; a
// text event is decided on the first read today, so its tests are pins. These use a port of their
// own: the scripted port reads `type` itself (`withDone`), which would count against the loop.
import { afterEach, describe, expect, test } from "vitest";
import type { LlmClient, LlmEvent } from "../../../src/adapters/llm/port.js";
import { say } from "../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import { createCallSession } from "../../../src/receptionist/call_session.js";
import type { CallSession } from "../../../src/receptionist/types.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import {
	CARRIED,
	resetTouched,
	touched,
	trapped,
} from "../../support/sweep_a_hostile_names.js";
import { coreOf } from "./confirmation_flow_support.js";
import {
	auditOf,
	collect,
	type Harness,
	loadLexicon,
	MemorySpool,
	openSession,
	said,
} from "./support.js";
import {
	ANSWER,
	auditText,
	carries,
	snapshotOf,
	speak,
	spoolTextAfterOutageEnd,
} from "./sweep_a_r1_support.js";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

type Field = "name" | "id" | "arguments";

/** What each field's getter answers on its first read (the value the loop must keep). */
const FIRST: Record<Field, string> = {
	name: "made_up_tool",
	id: "toolu_once",
	arguments: "{}",
};

/** `title` names the field; the arguments tests are pins (read once today). */
const FIELDS: { field: Field; title: string }[] = [
	{ field: "name", title: "name" },
	{ field: "id", title: "id" },
	{ field: "arguments", title: "PIN arguments" },
];

/**
 * A tool-call event whose `field` is a getter that counts its reads: a string the first time,
 * a trapped Proxy carrying caller-like text every time after. The other fields are plain.
 */
function flipping(field: Field): { event: LlmEvent; reads: () => number } {
	let reads = 0;
	const event: Record<string, unknown> = {
		type: "tool_call",
		id: FIRST.id,
		name: FIRST.name,
		arguments: {},
	};
	Object.defineProperty(event, field, {
		configurable: true,
		enumerable: true,
		get() {
			reads++;
			return reads === 1 ? FIRST[field] : trapped({ note: CARRIED });
		},
	});
	return { event: event as unknown as LlmEvent, reads: () => reads };
}

async function run(field: Field) {
	resetTouched();
	const { event, reads } = flipping(field);
	h = await openSession({
		steps: [{ events: [event] }, { events: say(ANSWER) }],
	});
	await collect(h.session.greet());
	const out = await speak(h, "Can you help me?");
	return { harness: h, out, reads: reads() };
}

describe("G1: each field of a tool-call event is read exactly once", () => {
	test.each(FIELDS)(
		"$title: the getter is read exactly once",
		async ({ field }) => {
			const { reads } = await run(field);
			expect(reads).toBe(1);
		},
	);

	test.each(FIELDS)(
		"$title: the turn does not throw and the model's next answer is spoken",
		async ({ field }) => {
			const { harness, out } = await run(field);
			expect(out).toEqual({ threw: false, said: ANSWER });
			expect(harness.scripted.requests).toHaveLength(2);
			expect(coreOf(harness).mode).toBe("normal");
		},
	);

	test.each(FIELDS)(
		"$title: snapshot() works; nothing the second value carries reaches the history, an audit row or a spool record",
		async ({ field }) => {
			const { harness } = await run(field);
			const snap = snapshotOf(harness);
			expect(snap.snapshot).toBe("ok");
			expect(carries("text" in snap ? snap.text : "")).toBe(false);
			expect(touched).toEqual([]);
			expect(carries(await auditText(harness))).toBe(false);
			const spool = await spoolTextAfterOutageEnd(harness);
			expect(spool).toMatchObject({ ended: "ok", records: 1 });
			expect(carries(spool.text)).toBe(false);
		},
	);
});

/** A port that answers each request with the next list of events, yielded as given (never read). */
function eventsPort(
	steps: LlmEvent[][],
): LlmClient & { requests: () => number } {
	let next = 0;
	return {
		requests: () => next,
		stream: (): AsyncIterable<LlmEvent> => {
			const events = steps[next] ?? [];
			next++;
			return (async function* () {
				for (const event of events) yield event;
			})();
		},
	};
}

async function sessionWith(llm: LlmClient): Promise<CallSession> {
	h = await openSession({});
	return createCallSession(
		{
			services: h.services,
			llm,
			registry: createPublicToolRegistry(),
			lexicon: loadLexicon(),
			spool: new MemorySpool(),
			monotonic_ms: () => 0,
			llm_timeout_ms: 5_000,
			reply_judge: new ScriptedReplyJudge([]),
			reply_judge_timeout_ms: 1_500,
		},
		{
			provider: "sim",
			provider_call_id: "g1-type",
			from_e164: null,
			to_e164: null,
			is_simulated: true,
		},
	);
}

/** An event whose `type` answers `first` on the first read and `after` on every later read. */
function flippingType(
	fields: Record<string, unknown>,
	first: string,
	after: string,
): { event: LlmEvent; reads: () => number } {
	let reads = 0;
	const event: Record<string, unknown> = { ...fields };
	Object.defineProperty(event, "type", {
		configurable: true,
		enumerable: true,
		get() {
			reads++;
			return reads === 1 ? first : after;
		},
	});
	return { event: event as unknown as LlmEvent, reads: () => reads };
}

const SPOKEN = "Hello there.";

async function runType(kind: "tool_call" | "text_delta") {
	const flipped =
		kind === "tool_call"
			? flippingType(
					{ id: "toolu_type", name: "made_up_tool", arguments: {} },
					"tool_call",
					"text_delta",
				)
			: flippingType({ text: `${SPOKEN} ` }, "text_delta", "tool_call");
	const llm = eventsPort([[flipped.event, { type: "done" }], say(ANSWER)]);
	const session = await sessionWith(llm);
	await collect(session.greet());
	const out = await collect(
		session.handleInput({ kind: "speech", text: "Can you help me?" }),
	).then(
		(events) => ({ threw: false as const, said: said(events).join(" ") }),
		(error: unknown) => ({
			threw: true as const,
			error_class:
				error instanceof Error ? error.constructor.name : typeof error,
		}),
	);
	const unknown = h
		? (await auditOf(h.db))
				.filter((a) => a.action === "tool_unknown")
				.map((a) => a.data)
		: [];
	return { out, reads: flipped.reads(), requests: llm.requests(), unknown };
}

describe("G1: the type of an event is read exactly once", () => {
	test("a tool-call event whose type turns into text_delta: the getter is read exactly once", async () => {
		expect((await runType("tool_call")).reads).toBe(1);
	});

	test("a tool-call event whose type turns into text_delta: no throw; handled as a tool call (refused as unknown), then the model's next answer", async () => {
		const { out, requests, unknown } = await runType("tool_call");
		expect(out).toEqual({ threw: false, said: ANSWER });
		expect(requests).toBe(2);
		expect(unknown).toEqual([{ attempted_name_length: 12, scope: "public" }]);
	});

	test("PIN a text event whose type turns into tool_call: the getter is read exactly once", async () => {
		expect((await runType("text_delta")).reads).toBe(1);
	});

	test("PIN a text event whose type turns into tool_call: no throw; handled as text: its words are said, no tool call, one request", async () => {
		const { out, requests, unknown } = await runType("text_delta");
		expect(out).toEqual({ threw: false, said: SPOKEN });
		expect(requests).toBe(1);
		expect(unknown).toEqual([]);
	});
});
