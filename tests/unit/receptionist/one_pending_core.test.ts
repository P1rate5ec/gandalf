// Wave 2 task 9, the pinned session state (brief, "Interfaces"): emitPrompt speaks a prompt
// sentence by sentence and records where its read-back content ends; any later emit clears
// that; persistTurn carries it to core.promptTurn; beginTurn moves awaitingReplyFor into the
// new turn's awaitingAtStart. No database: the call has no id, so nothing is written.
import { describe, expect, test } from "vitest";
import { ManualClock } from "../../../src/adapters/clock/manual.js";
import { SequentialIdGenerator } from "../../../src/adapters/ids/sequential.js";
import { ScriptedLlmClient } from "../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import { parseBusinessConfig } from "../../../src/config/business.js";
import type { Database } from "../../../src/db/client.js";
import { SessionCore } from "../../../src/receptionist/session_core.js";
import type { OutputEvent } from "../../../src/receptionist/types.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import { CALLER, loadLexicon, MemorySpool, START } from "./support.js";

const CONTENT =
	"I have your name as Ana Lima. Your phone number is 4 1 6, 5 5 5, 0 1 0 1.";
const CONTENT_WORDS = 21;
const TEXT = `${CONTENT} Is that right?`;

function newCore(): SessionCore {
	const services = {
		// Never touched: with no call id the core writes nothing.
		db: undefined as unknown as Database,
		clock: new ManualClock(START),
		ids: new SequentialIdGenerator(),
		config: parseBusinessConfig({}),
	};
	return new SessionCore(
		{
			services,
			llm: new ScriptedLlmClient([]),
			registry: createPublicToolRegistry(),
			lexicon: loadLexicon(),
			spool: new MemorySpool(),
			monotonic_ms: () => 0,
			llm_timeout_ms: 1_000,
			reply_judge: new ScriptedReplyJudge([]),
			reply_judge_timeout_ms: 1_000,
		},
		{
			provider: "sim",
			provider_call_id: "core-1",
			from_e164: CALLER,
			to_e164: null,
			is_simulated: true,
		},
	);
}

async function drain(events: AsyncIterable<OutputEvent>): Promise<string[]> {
	const out: string[] = [];
	for await (const event of events)
		if (event.type === "say") out.push(event.text);
	return out;
}

const prompt = (source: "tool" | "code") => ({
	action_id: "a1",
	content: CONTENT,
	text: TEXT,
	source,
});

describe("emitPrompt (R2-W2-A2)", () => {
	test("each sentence of the prompt is one say event; promptFor is set after the last", async () => {
		const core = newCore();
		const turn = core.beginTurn();
		expect(turn.proposed).toEqual([]);
		expect(turn.promptFor).toBeUndefined();
		expect(await drain(core.emitPrompt(turn, prompt("tool")))).toEqual([
			"I have your name as Ana Lima.",
			"Your phone number is 4 1 6, 5 5 5, 0 1 0 1.",
			"Is that right?",
		]);
		expect(turn.texts.join(" ")).toBe(TEXT);
		expect(turn.promptFor).toEqual({
			action_id: "a1",
			content_end: CONTENT_WORDS,
		});
	});

	test("content_end counts the turn's earlier words with the word-prefix rule (keyless tokens skipped)", async () => {
		const core = newCore();
		const turn = core.beginTurn();
		core.emit(turn, "Okay – got it.");
		await drain(core.emitPrompt(turn, prompt("tool")));
		expect(turn.promptFor?.content_end).toBe(3 + CONTENT_WORDS);
	});

	test("any later emit in the turn clears promptFor", async () => {
		const core = newCore();
		const turn = core.beginTurn();
		await drain(core.emitPrompt(turn, prompt("tool")));
		expect(turn.promptFor).toBeDefined();
		core.emit(turn, "Anything else?");
		expect(turn.promptFor).toBeUndefined();
	});

	test("source tool adds no history entry; source code adds one assistant entry with the whole text", async () => {
		const core = newCore();
		const before = core.history.snapshot().length;
		const t1 = core.beginTurn();
		await drain(core.emitPrompt(t1, prompt("tool")));
		expect(core.history.snapshot()).toHaveLength(before);
		const t2 = core.beginTurn();
		await drain(core.emitPrompt(t2, prompt("code")));
		const added = core.history.snapshot().slice(before);
		expect(added).toEqual([{ role: "assistant", text: TEXT, tool_calls: [] }]);
	});
});

describe("promptTurn and awaitingReplyFor", () => {
	test("persistTurn sets promptTurn from the turn's promptFor, and clears it after a turn without one", async () => {
		const core = newCore();
		const t1 = core.beginTurn();
		await drain(core.emitPrompt(t1, prompt("tool")));
		await core.persistTurn(t1);
		expect(core.promptTurn).toEqual({
			turn_id: t1.id,
			action_id: "a1",
			content_end: CONTENT_WORDS,
		});
		const t2 = core.beginTurn();
		core.emit(t2, "Sure thing.");
		await core.persistTurn(t2);
		expect(core.promptTurn).toBeUndefined();
	});

	test("a turn that says nothing clears promptTurn too", async () => {
		const core = newCore();
		const t1 = core.beginTurn();
		await drain(core.emitPrompt(t1, prompt("tool")));
		await core.persistTurn(t1);
		expect(core.promptTurn?.turn_id).toBe(t1.id);
		await core.persistTurn(core.beginTurn());
		expect(core.promptTurn).toBeUndefined();
	});

	test("a prompt followed by another sentence leaves no promptTurn", async () => {
		const core = newCore();
		const turn = core.beginTurn();
		await drain(core.emitPrompt(turn, prompt("tool")));
		core.emit(turn, "Anything else?");
		await core.persistTurn(turn);
		expect(core.promptTurn).toBeUndefined();
	});

	test("beginTurn moves awaitingReplyFor into the new turn's awaitingAtStart and clears it", () => {
		const core = newCore();
		expect(core.awaitingReplyFor).toBeUndefined();
		core.awaitingReplyFor = "a1";
		const t1 = core.beginTurn();
		expect(t1.awaitingAtStart).toBe("a1");
		expect(core.awaitingReplyFor).toBeUndefined();
		const t2 = core.beginTurn();
		expect(t2.awaitingAtStart).toBeUndefined();
	});
});
