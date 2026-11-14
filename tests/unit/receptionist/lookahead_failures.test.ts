// Task 5 review follow-up (K-03 with R-13): a model stream that fails mid-reply. A held
// sentence is not partial speech: the attempt is retried and the sentence spoken once. A
// released sentence is partial speech: the call goes to the fallback and the held one is
// never spoken. Words dropped before a tool call are audited by count even when the stream fails.
import { afterEach, describe, expect, test } from "vitest";
import {
	type LlmClient,
	LlmError,
	type LlmEvent,
	type LlmRequest,
} from "../../../src/adapters/llm/port.js";
import { say } from "../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import { createCallSession } from "../../../src/receptionist/call_session.js";
import type { CallSession } from "../../../src/receptionist/types.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import {
	auditOf,
	collect,
	type Harness,
	loadLexicon,
	MemorySpool,
	openSession,
	said,
	turnsOf,
} from "./support.js";

const APOLOGY =
	"I'm sorry, I'm having some trouble on my end, but I can still take a message.";
const ASK_NAME = "Could I have your name, please?";

/** One model call: these events, then (when `fail` is set) the stream throws. */
type Attempt = { events: LlmEvent[]; fail?: boolean };

/** A model whose stream can throw after some deltas (the scripted client cannot). */
function failingModel(attempts: Attempt[]): {
	llm: LlmClient;
	requests: LlmRequest[];
} {
	const requests: LlmRequest[] = [];
	const llm: LlmClient = {
		stream(request): AsyncIterable<LlmEvent> {
			requests.push(structuredClone(request));
			const attempt = attempts[requests.length - 1];
			if (attempt === undefined) throw new Error("model script exhausted");
			return (async function* () {
				for (const event of attempt.events) yield event;
				if (attempt.fail) throw new LlmError("unavailable", "dropped");
			})();
		},
	};
	return { llm, requests };
}

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

/** A session on a fresh database whose model is `llm` (no caller ID, as in failures.test.ts). */
async function sessionWith(llm: LlmClient): Promise<CallSession> {
	h = await openSession({});
	const session = createCallSession(
		{
			services: h.services,
			llm,
			registry: createPublicToolRegistry(),
			lexicon: loadLexicon(),
			spool: new MemorySpool(),
			monotonic_ms: () => 0,
			llm_timeout_ms: 1000,
			reply_judge: new ScriptedReplyJudge([]),
			reply_judge_timeout_ms: 1_500,
		},
		{
			provider: "sim",
			provider_call_id: "lookahead-failure",
			from_e164: null,
			to_e164: null,
			is_simulated: true,
		},
	);
	await collect(session.greet());
	return session;
}

const delta = (text: string): LlmEvent => ({ type: "text_delta", text });

async function storedTexts(session: CallSession): Promise<string[]> {
	if (h === undefined) throw new Error("no harness");
	return (await turnsOf(h.db, session.callId)).map((t) => t.text);
}

async function auditRows(): Promise<{ action: string; data: unknown }[]> {
	if (h === undefined) throw new Error("no harness");
	return auditOf(h.db);
}

describe("a model stream that fails mid-reply (K-03, R-13)", () => {
	test("a failure while a sentence is only held is retried, and the sentence is spoken once", async () => {
		const model = failingModel([
			{ events: [delta("Sure thing. ")], fail: true },
			{ events: say("Sure thing. Which city?") },
		]);
		const session = await sessionWith(model.llm);
		const events = await collect(
			session.handleInput({ kind: "speech", text: "I need a deck." }),
		);
		expect(said(events)).toEqual(["Sure thing.", "Which city?"]);
		expect(model.requests).toHaveLength(2);
		expect(said(events)).not.toContain(APOLOGY);
		expect((await auditRows()).map((a) => a.action)).not.toContain(
			"llm_fallback_entered",
		);
		// The failed attempt left nothing behind: the retry sees the same messages.
		expect(model.requests[1]?.messages).toEqual(model.requests[0]?.messages);
	});

	test("a failure after a sentence was released goes to the fallback, and the held sentence is never spoken", async () => {
		const model = failingModel([
			{ events: [delta("Okay. All done now. ")], fail: true },
		]);
		const session = await sessionWith(model.llm);
		const events = await collect(
			session.handleInput({ kind: "speech", text: "I need a deck." }),
		);
		expect(said(events)).toEqual(["Okay.", APOLOGY, ASK_NAME]);
		expect(model.requests).toHaveLength(1);
		const fallback = (await auditRows()).find(
			(a) => a.action === "llm_fallback_entered",
		);
		expect(fallback?.data).toMatchObject({ error_kind: "unavailable" });
		// The call carries on in the fallback; the model is never asked again.
		const next = await collect(
			session.handleInput({ kind: "speech", text: "Ana Lima" }),
		);
		expect(said(next).join(" ")).not.toContain("All done now");
		expect(model.requests).toHaveLength(1);
		const stored = await storedTexts(session);
		expect(stored.length).toBeGreaterThan(0);
		for (const text of stored) expect(text).not.toContain("All done now");
	});

	test("a failure after a tool call still audits the words dropped before it, by count only", async () => {
		const model = failingModel([
			{
				events: [
					delta("Your booking is set. "),
					{
						type: "tool_call",
						id: "c1",
						name: "request_callback",
						arguments: { reason: "deck question" },
					},
				],
				fail: true,
			},
			{ events: say("Which day suits you?") },
		]);
		const session = await sessionWith(model.llm);
		const events = await collect(
			session.handleInput({ kind: "speech", text: "I need a deck." }),
		);
		expect(said(events)).toEqual(["Which day suits you?"]);
		const audit = await auditRows();
		expect(audit.filter((a) => a.action === "pre_tool_text_dropped")).toEqual([
			{ action: "pre_tool_text_dropped", data: { count: 1 } },
		]);
		expect(JSON.stringify(audit.map((a) => a.data))).not.toContain(
			"booking is set",
		);
		// The failed attempt's tool call never ran and never entered history.
		expect(model.requests[1]?.messages).toEqual(model.requests[0]?.messages);
		const stored = await storedTexts(session);
		expect(stored.length).toBeGreaterThan(0);
		for (const text of stored) expect(text).not.toContain("booking is set");
	});
});
