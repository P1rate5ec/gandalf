// Task 5 (K-03): each model sentence is held until the next piece of the reply shows what
// follows it. A sentence followed by a tool call is never spoken, never enters history or the
// stored turn, and is audited by count only.
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import type { LlmEvent } from "../../../src/adapters/llm/port.js";
import { say } from "../../../src/adapters/llm/scripted.js";
import {
	SAFE_REPLACEMENT_LINE,
	SentenceSplitter,
} from "../../../src/domain/safety/index.js";
import { LookaheadEmitter } from "../../../src/receptionist/lookahead.js";
import { PUBLIC_TOOL_DEFINITIONS } from "../../../src/tools/public/index.js";
import { defineTool, ToolRegistry } from "../../../src/tools/registry.js";
import {
	auditActions,
	auditOf,
	collect,
	type Harness,
	openSession,
	played,
	said,
	toolMessageOf,
	tools,
	turnsOf,
} from "./support.js";

describe("LookaheadEmitter (brief)", () => {
	test("a sentence is released when the next text starts", () => {
		const e = new LookaheadEmitter();
		expect(e.text("Sure thing. ")).toEqual([]);
		expect(e.text("Which ")).toEqual(["Sure thing."]);
		expect(e.text("city? ")).toEqual([]);
		expect(e.end()).toEqual(["Which city?"]);
		expect(e.dropped).toBe(0);
	});
	test("two sentences in one delta: the first is released, the last is held", () => {
		const e = new LookaheadEmitter();
		expect(e.text("Hi. Thanks. ")).toEqual(["Hi."]);
		expect(e.end()).toEqual(["Thanks."]);
	});
	test("the sentence right before a tool call is dropped", () => {
		const e = new LookaheadEmitter();
		e.text("Your details are saved. ");
		e.toolCall();
		expect(e.end()).toEqual([]);
		expect(e.dropped).toBe(1);
	});
	test("an earlier sentence is spoken; the unfinished one before the call is dropped", () => {
		const e = new LookaheadEmitter();
		expect(e.text("Let me check. You're ")).toEqual(["Let me check."]);
		expect(e.text("booked.")).toEqual([]);
		e.toolCall();
		expect(e.end()).toEqual([]);
		expect(e.dropped).toBe(1);
	});
	test("whitespace alone does not release a held sentence", () => {
		const e = new LookaheadEmitter();
		e.text("Done. ");
		expect(e.text("  ")).toEqual([]);
		expect(e.end()).toEqual(["Done."]);
	});
	test("text after a tool call in the same response is dropped too", () => {
		const e = new LookaheadEmitter();
		e.text("A start. ");
		e.toolCall();
		expect(e.text("More words. ")).toEqual([]);
		expect(e.end()).toEqual([]);
		expect(e.dropped).toBe(2);
	});
	test("abort discards what is held", () => {
		const e = new LookaheadEmitter();
		e.text("Half done. ");
		e.abort();
		expect(e.end()).toEqual([]);
	});
});

describe("LookaheadEmitter (rules 1 to 7, edges)", () => {
	test("rule 2: a delta that completes a sentence and starts another releases both, holding only the unfinished tail", () => {
		const e = new LookaheadEmitter();
		expect(e.text("Hello. ")).toEqual([]);
		expect(e.text("Sure thing. Which ")).toEqual(["Hello.", "Sure thing."]);
		expect(e.end()).toEqual(["Which"]);
		expect(e.dropped).toBe(0);
	});
	test("rule 6: end() on an open emitter returns an unfinished last sentence", () => {
		const e = new LookaheadEmitter();
		expect(e.text("Sure. Which city")).toEqual(["Sure."]);
		expect(e.end()).toEqual(["Which city"]);
	});
	test("rule 5: several text deltas after the close add 1 in total, at end()", () => {
		const e = new LookaheadEmitter();
		e.text("Saved. ");
		e.toolCall();
		expect(e.dropped).toBe(1);
		expect(e.text("More. ")).toEqual([]);
		expect(e.text("And more. ")).toEqual([]);
		expect(e.text("Still more")).toEqual([]);
		expect(e.dropped).toBe(1);
		expect(e.end()).toEqual([]);
		expect(e.dropped).toBe(2);
	});
	test("rule 5: whitespace after a tool call is not counted", () => {
		const e = new LookaheadEmitter();
		e.text("Saved. ");
		e.toolCall();
		expect(e.text("  \n")).toEqual([]);
		expect(e.end()).toEqual([]);
		expect(e.dropped).toBe(1);
	});
	test("rule 4: a tool call with no text before it drops nothing", () => {
		const e = new LookaheadEmitter();
		e.toolCall();
		expect(e.end()).toEqual([]);
		expect(e.dropped).toBe(0);
	});
	test("rule 4: whitespace before a tool call is not counted as dropped", () => {
		const e = new LookaheadEmitter();
		expect(e.text(" \n ")).toEqual([]);
		e.toolCall();
		expect(e.end()).toEqual([]);
		expect(e.dropped).toBe(0);
	});
	test("rule 4: a second toolCall() changes nothing", () => {
		const e = new LookaheadEmitter();
		e.text("Saved. ");
		e.toolCall();
		e.toolCall();
		expect(e.end()).toEqual([]);
		expect(e.dropped).toBe(1);
	});
	test("rule 6: a closed emitter with nothing held or pending ends with nothing", () => {
		const e = new LookaheadEmitter();
		expect(e.text("Let me check. ")).toEqual([]);
		expect(e.text("One ")).toEqual(["Let me check."]);
		e.toolCall();
		expect(e.end()).toEqual([]);
		expect(e.dropped).toBe(1);
	});
	test("rule 7: abort then text releases nothing", () => {
		const e = new LookaheadEmitter();
		e.text("Half done. ");
		e.abort();
		expect(e.text("More words. ")).toEqual([]);
		expect(e.end()).toEqual([]);
	});
	test("an empty reply releases nothing and drops nothing", () => {
		const e = new LookaheadEmitter();
		expect(e.text("")).toEqual([]);
		expect(e.end()).toEqual([]);
		expect(e.dropped).toBe(0);
	});
	test("a reply of only whitespace releases nothing and drops nothing", () => {
		const e = new LookaheadEmitter();
		expect(e.text("  ")).toEqual([]);
		expect(e.text("\n")).toEqual([]);
		expect(e.end()).toEqual([]);
		expect(e.dropped).toBe(0);
	});
	test("a closing quote stays with its sentence", () => {
		const e = new LookaheadEmitter();
		expect(e.text('He said "stop." ')).toEqual([]);
		expect(e.text("Then ")).toEqual(['He said "stop."']);
		expect(e.end()).toEqual(["Then"]);
	});
	test("an abbreviation does not end the held sentence", () => {
		const e = new LookaheadEmitter();
		expect(e.text("We are at 12 Main St. ")).toEqual([]);
		expect(e.text("in town. ")).toEqual([]);
		expect(e.end()).toEqual(["We are at 12 Main St. in town."]);
	});
	test("an amount split across deltas is never released in parts", () => {
		const e = new LookaheadEmitter();
		expect(e.text("That is $1. ")).toEqual([]);
		expect(e.text("200 total. ")).toEqual([]);
		expect(e.end()).toEqual(["That is $1. 200 total."]);
	});
	test("an unfinished abbreviation sentence before a tool call is dropped", () => {
		const e = new LookaheadEmitter();
		expect(e.text("You are booked on Main St. ")).toEqual([]);
		e.toolCall();
		expect(e.end()).toEqual([]);
		expect(e.dropped).toBe(1);
	});
});

describe("SentenceSplitter.hasPending", () => {
	test("is true only while the buffer holds non-whitespace text", () => {
		const s = new SentenceSplitter();
		expect(s.hasPending()).toBe(false);
		s.push("Hello");
		expect(s.hasPending()).toBe(true);
		s.push(" there. ");
		expect(s.hasPending()).toBe(false);
		s.push("  \n");
		expect(s.hasPending()).toBe(false);
		s.push("It is $1. ");
		expect(s.hasPending()).toBe(true);
		s.flush();
		expect(s.hasPending()).toBe(false);
	});
});

// ---- Session level: the dialogue loop uses the emitter (K-03) ----

const HOURS = "We are open nine to five.";
const testTool = defineTool({
	name: "test_tool",
	scope: "public",
	description: "A read-only test tool that speaks a fixed line.",
	args: z.strictObject({}),
	tier: 0,
	async execute() {
		return { status: "ok", speak: HOURS };
	},
});
const registry = new ToolRegistry("public", [
	...PUBLIC_TOOL_DEFINITIONS,
	testTool,
]);
const callTestTool = (speak: string) =>
	tools({ id: "t1", name: "test_tool", args: {}, speak });

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

async function turn(harness: Harness, text: string) {
	return collect(harness.session.handleInput({ kind: "speech", text }));
}

async function assistantTurnTexts(harness: Harness): Promise<string[]> {
	return (await turnsOf(harness.db, harness.session.callId))
		.filter((t) => t.role === "assistant")
		.map((t) => t.text);
}

describe("words before a tool call (K-03)", () => {
	test("K-03: the sentence before a tool call is not spoken, not in history, not stored, and audited by count", async () => {
		h = await openSession({
			steps: [
				tools({
					id: "s1",
					name: "save_caller_details",
					args: { full_name: "Ana Lima", phone: "416 555 0101" },
					speak: "Got it. Your details are saved.",
				}),
				{ events: say("Okay.") },
			],
		});
		await collect(h.session.greet());
		const events = await turn(h, "I'm Ana Lima, 416 555 0101.");
		expect(said(events)).toContain("Got it.");
		expect(said(events)).toContain("I have your name as Ana Lima.");
		expect(said(events).join(" ")).not.toContain("Your details are saved.");
		// Task 9: the proposal ends the turn, so the model's view is read on the next turn.
		await turn(h, "One more thing.");
		const later = h.scripted.requests[1];
		expect(later).toBeDefined();
		const assistants = (later?.messages ?? []).filter(
			(m) => m.role === "assistant",
		);
		expect(JSON.stringify(assistants)).toContain("Got it.");
		expect(JSON.stringify(assistants)).not.toContain("Your details are saved");
		const stored = await assistantTurnTexts(h);
		expect(stored.length).toBeGreaterThan(0);
		for (const text of stored)
			expect(text).not.toContain("Your details are saved");
		const dropped = (await auditOf(h.db)).filter(
			(a) => a.action === "pre_tool_text_dropped",
		);
		expect(dropped).toHaveLength(1);
		expect(dropped[0]?.data).toEqual({ count: 1 });
	});

	test("a single sentence then a tool call: nothing of it is spoken, the tool speaks, and history stays well-formed", async () => {
		h = await openSession({
			registry,
			steps: [callTestTool("Your booking is confirmed. "), { events: say("") }],
		});
		await collect(h.session.greet());
		const events = await turn(h, "When are you open?");
		expect(said(events)).toEqual([HOURS]);
		const messages = h.scripted.requests[1]?.messages ?? [];
		const index = messages.findIndex(
			(m) => m.role === "assistant" && m.tool_calls.some((c) => c.id === "t1"),
		);
		const assistant = messages[index];
		const next = messages[index + 1];
		expect(assistant).toMatchObject({
			role: "assistant",
			text: "",
			tool_calls: [{ id: "t1", name: "test_tool" }],
		});
		expect(next).toMatchObject({
			role: "tool",
			tool_call_id: "t1",
			name: "test_tool",
		});
		expect(JSON.stringify(messages)).not.toContain("booking is confirmed");
		expect(
			(await auditOf(h.db)).filter((a) => a.action === "pre_tool_text_dropped"),
		).toEqual([{ action: "pre_tool_text_dropped", data: { count: 1 } }]);
	});

	test("a reply with no tool call is spoken in full and unchanged, its last sentence included", async () => {
		const reply = "Sure thing. Which city is the job in?";
		h = await openSession({ steps: [{ events: say(reply) }] });
		await collect(h.session.greet());
		const events = await turn(h, "I need a deck.");
		expect(said(events)).toEqual(["Sure thing.", "Which city is the job in?"]);
		expect(await assistantTurnTexts(h)).toContain(reply);
		expect(await auditActions(h)).not.toContain("pre_tool_text_dropped");
	});

	test("dropped text reaches no audit data, no stored turn, no /spoken basis and no later model request", async () => {
		h = await openSession({
			registry,
			steps: [
				callTestTool("Let me look. Your booking is confirmed."),
				{ events: say("") },
				{ events: say("Anything else?") },
			],
		});
		await collect(h.session.greet());
		const first = await turn(h, "When are you open?");
		expect(said(first)).toEqual(["Let me look.", HOURS]);
		// The transport reports everything it was given as heard (R-14).
		await played(h, first);
		await turn(h, "No, that's all.");
		const dropped = "booking is confirmed";
		const auditData = JSON.stringify((await auditOf(h.db)).map((a) => a.data));
		expect(auditData).not.toContain(dropped);
		const stored = await assistantTurnTexts(h);
		expect(stored.length).toBeGreaterThan(0);
		for (const text of stored) expect(text).not.toContain(dropped);
		const later = h.scripted.requests[2];
		// Every message of every later request: assistant, tool, user (not tool specs or the prompt).
		expect(h.scripted.requests.length).toBeGreaterThan(1);
		for (const request of h.scripted.requests.slice(1))
			expect(JSON.stringify(request.messages)).not.toContain(dropped);
		// The /spoken basis holds only emitted words: the full report lines up exactly.
		const assistant = (later?.messages ?? []).find(
			(m) => m.role === "assistant" && m.tool_calls.some((c) => c.id === "t1"),
		);
		expect(assistant).toMatchObject({ text: "Let me look." });
		const tool = JSON.parse(toolMessageOf(later, "test_tool"));
		expect(tool.spoken_to_caller_by_system).toBe(HOURS);
		expect(tool).not.toHaveProperty("heard_in_full");
	});

	test("a released last sentence with an unbacked price is still blocked by the guard", async () => {
		h = await openSession({ steps: [{ events: say("Okay. It costs $90.") }] });
		await collect(h.session.greet());
		const events = await turn(h, "How much?");
		expect(said(events)).toEqual(["Okay.", SAFE_REPLACEMENT_LINE]);
		expect(said(events).join(" ")).not.toContain("$90");
		const blocked = (await auditOf(h.db)).filter(
			(a) => a.action === "guard_blocked",
		);
		expect(blocked).toHaveLength(1);
		expect(blocked[0]?.data).toMatchObject({ violation_kinds: ["money"] });
	});

	test("the first sentence is emitted when the next sentence's first text arrives, not at the end of the stream", async () => {
		const log: string[] = [];
		const delta = (text: string): LlmEvent => ({
			type: "text_delta",
			get text() {
				log.push(`read:${text}`);
				return text;
			},
		});
		h = await openSession({
			steps: [
				{
					events: [
						delta("Sure "),
						delta("thing. "),
						delta("W"),
						delta("here "),
						delta("is the job?"),
					],
				},
			],
		});
		await collect(h.session.greet());
		for await (const event of h.session.handleInput({
			kind: "speech",
			text: "I need a quote",
		}))
			if (event.type === "say") log.push(`say:${event.text}`);
		const at = (entry: string) => log.indexOf(entry);
		expect(at("say:Sure thing.")).toBeGreaterThan(at("read:W"));
		expect(at("say:Sure thing.")).toBeLessThan(at("read:here "));
		expect(log.filter((l) => l.startsWith("say:"))).toEqual([
			"say:Sure thing.",
			"say:Where is the job?",
		]);
	});
});
