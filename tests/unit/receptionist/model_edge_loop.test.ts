/**
 * Model-edge task, the dialogue loop's side (ME-1, ME-4, ME-7): the loop's request carries no
 * sampling field; an unusable response takes the controlled fallback with its reason and refusal
 * category in the structured log (never content); a refusal is not retried; and inside a turn's
 * tool loop the response's own content goes back with the assistant message. The last test runs
 * the real adapter against the local fake provider through a whole call session.
 */
import { afterEach, describe, expect, it } from "vitest";
import { AnthropicLlmClient } from "../../../src/adapters/llm/anthropic.js";
import {
	type LlmClient,
	type LlmEvent,
	type LlmRequest,
	LlmUnusableResponse,
} from "../../../src/adapters/llm/port.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import { createCallSession } from "../../../src/receptionist/call_session.js";
import type { CallSession } from "../../../src/receptionist/types.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import {
	blockStop,
	FakeProvider,
	jsonDelta,
	messageEndWith,
	messageStart,
	sseReply,
	textDelta,
	textStart,
	toolStart,
} from "../../contract/llm/fake_provider.js";
import {
	auditActions,
	auditOf,
	collect,
	type Harness,
	loadLexicon,
	MemorySpool,
	openSession,
	said,
} from "./support.js";

const APOLOGY =
	"I'm sorry, I'm having some trouble on my end, but I can still take a message.";

let h: Harness | undefined;
let provider: FakeProvider | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
	await provider?.stop();
	provider = undefined;
});

interface Logged {
	fields: Record<string, unknown>;
	message: string;
}

async function sessionWith(
	llm: LlmClient,
): Promise<{ session: CallSession; logged: Logged[] }> {
	h = await openSession({});
	const logged: Logged[] = [];
	const session = createCallSession(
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
			logger: { warn: (fields, message) => logged.push({ fields, message }) },
		},
		{
			provider: "sim",
			provider_call_id: "model-edge-1",
			from_e164: null,
			to_e164: null,
			is_simulated: true,
		},
	);
	await collect(session.greet());
	return { session, logged };
}

/** A client that answers each call from a list of scripted behaviours, recording requests. */
function scripted(
	steps: ((request: LlmRequest) => AsyncGenerator<LlmEvent>)[],
): LlmClient & { requests: LlmRequest[] } {
	const requests: LlmRequest[] = [];
	return {
		requests,
		stream(request) {
			requests.push(structuredClone(request));
			const step = steps[requests.length - 1];
			if (step === undefined) throw new Error("script exhausted");
			return step(request);
		},
	};
}

const fails = (error: Error) =>
	async function* (): AsyncGenerator<LlmEvent> {
		yield* [];
		throw error;
	};
const answers = (events: LlmEvent[]) =>
	async function* (): AsyncGenerator<LlmEvent> {
		yield* events;
	};

describe("ME-1 the loop's request has no sampling field", () => {
	it("no temperature, top_p or top_k on the request the adapter receives", async () => {
		const llm = scripted([
			answers([{ type: "text_delta", text: "Hi." }, { type: "done" }]),
		]);
		const { session } = await sessionWith(llm);
		await collect(session.handleInput({ kind: "speech", text: "hello" }));
		expect(llm.requests).toHaveLength(1);
		for (const key of ["temperature", "top_p", "top_k"])
			expect(Object.hasOwn(llm.requests[0] ?? {}, key)).toBe(false);
	});
});

describe("ME-4 an unusable response takes the controlled fallback", () => {
	it("a refusal: not retried, the fallback is entered, the log names the reason and category only", async () => {
		const llm = scripted([
			fails(new LlmUnusableResponse("stop_refusal", "cyber")),
			answers([
				{ type: "text_delta", text: "Should never be said." },
				{ type: "done" },
			]),
		]);
		const { session, logged } = await sessionWith(llm);
		const events = await collect(
			session.handleInput({ kind: "speech", text: "hello" }),
		);
		expect(llm.requests).toHaveLength(1);
		expect(said(events)[0]).toBe(APOLOGY);
		const entry = logged.find((l) => l.fields.event === "llm_fallback_entered");
		expect(entry?.fields).toMatchObject({
			error_kind: "invalid_response",
			error_class: "LlmUnusableResponse",
			unusable_reason: "stop_refusal",
			refusal_category: "cyber",
		});
		const audit = (h ? await auditOf(h.db) : []).find(
			(a) => a.action === "llm_fallback_entered",
		);
		expect(audit?.data).toMatchObject({ error_kind: "invalid_response" });
	});

	// MR-9 (review round 1) superseded the first step's old "stop_max_tokens": that stop is no
	// longer retried (model_edge_loop_round1.test.ts); another unusable reason keeps the retry.
	it("any other unusable response is retried once, as before, then the fallback names its reason", async () => {
		const llm = scripted([
			fails(new LlmUnusableResponse("stream_incomplete")),
			fails(new LlmUnusableResponse("tool_name_not_string")),
		]);
		const { session, logged } = await sessionWith(llm);
		const events = await collect(
			session.handleInput({ kind: "speech", text: "hello" }),
		);
		expect(llm.requests).toHaveLength(2);
		expect(said(events)[0]).toBe(APOLOGY);
		const entry = logged.find((l) => l.fields.event === "llm_fallback_entered");
		expect(entry?.fields).toMatchObject({
			error_kind: "invalid_response",
			unusable_reason: "tool_name_not_string",
		});
		expect(Object.hasOwn(entry?.fields ?? {}, "refusal_category")).toBe(false);
	});
});

describe("ME-7 the response's own content goes back inside the turn", () => {
	it("the assistant message of round one carries the content round one produced, into round two", async () => {
		const content = { provider: "test", data: { blocks: ["opaque"] } };
		const llm = scripted([
			answers([
				{
					type: "tool_call",
					id: "toolu_1",
					name: "get_business_info",
					arguments: { topic: "hours" },
				},
				{ type: "done", content },
			]),
			answers([{ type: "text_delta", text: "Let me see." }, { type: "done" }]),
		]);
		const { session } = await sessionWith(llm);
		await collect(
			session.handleInput({ kind: "speech", text: "when are you open" }),
		);
		expect(llm.requests).toHaveLength(2);
		const assistant = llm.requests[1]?.messages.find(
			(m) => m.role === "assistant" && m.tool_calls.length > 0,
		);
		expect(assistant).toMatchObject({ provider_content: content });
	});
});

describe("the real adapter through a whole call (fake provider)", () => {
	it("a tool call in a refused response is never run, and the call takes the fallback", async () => {
		provider = new FakeProvider();
		await provider.start();
		provider.on(
			sseReply([
				messageStart(),
				textStart(0),
				textDelta(0, "One moment. "),
				blockStop(0),
				toolStart(1, "toolu_1", "end_call"),
				jsonDelta(1, "{}"),
				blockStop(1),
				...messageEndWith({
					stop_reason: "refusal",
					stop_details: { category: "general_harms", explanation: "EXPL-9" },
				}),
			]),
		);
		const llm = new AnthropicLlmClient({
			apiKey: "sk-test-loop", // gitleaks:allow (fake key)
			model: "claude-sonnet-5-5",
			timeoutMs: 5_000,
			baseURL: provider.baseURL,
			logger: { warn: () => undefined },
		});
		const { session, logged } = await sessionWith(llm);
		const events = await collect(
			session.handleInput({ kind: "speech", text: "hello" }),
		);
		expect(provider.seen).toHaveLength(1);
		expect(said(events)).toContain(APOLOGY);
		expect(
			events.some((e) => e.type === "action" && e.action.kind === "hangup"),
		).toBe(false);
		const actions = h ? await auditActions(h) : [];
		expect(actions).toContain("llm_fallback_entered");
		expect(JSON.stringify(logged)).not.toContain("EXPL-9");
		expect(JSON.stringify(logged)).not.toContain("One moment");
	});
});
