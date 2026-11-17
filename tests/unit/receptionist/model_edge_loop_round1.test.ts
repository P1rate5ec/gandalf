/**
 * Model edge, fix round 1, the dialogue loop's side (review of 486a911: MR-3, MR-9, MR-11).
 * The reviewer's loop probe (its review_probe_loop.test.ts) is adopted inverted.
 */
import { afterEach, describe, expect, it } from "vitest";
import { AnthropicLlmClient } from "../../../src/adapters/llm/anthropic.js";
import {
	type LlmClient,
	type LlmEvent,
	type LlmRequest,
	LlmUnusableResponse,
	type UnusableReason,
} from "../../../src/adapters/llm/port.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import { createCallSession } from "../../../src/receptionist/call_session.js";
import { History } from "../../../src/receptionist/history.js";
import type { CallSession } from "../../../src/receptionist/types.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import {
	blockStop,
	FakeProvider,
	messageEnd,
	messageStart,
	signatureDelta,
	sseReply,
	thinkingStart,
} from "../../contract/llm/fake_provider.js";
import {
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
	config: unknown = {},
): Promise<{ session: CallSession; logged: Logged[] }> {
	h = await openSession({ config });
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
			provider_call_id: "model-edge-round1",
			from_e164: null,
			to_e164: null,
			is_simulated: true,
		},
	);
	await collect(session.greet());
	return { session, logged };
}

function scripted(
	steps: (() => AsyncGenerator<LlmEvent>)[],
): LlmClient & { requests: LlmRequest[] } {
	const requests: LlmRequest[] = [];
	return {
		requests,
		stream(request) {
			requests.push(structuredClone(request));
			const step = steps[requests.length - 1];
			if (step === undefined) throw new Error("script exhausted");
			return step();
		},
	};
}
const answers = (events: LlmEvent[]) =>
	async function* (): AsyncGenerator<LlmEvent> {
		yield* events;
	};
const fails = (reason: UnusableReason) =>
	async function* (): AsyncGenerator<LlmEvent> {
		yield* [];
		throw new LlmUnusableResponse(reason);
	};
const fallbackEntry = (logged: Logged[]) =>
	logged.find((l) => l.fields.event === "llm_fallback_entered")?.fields;

describe("MR-3 a clean response with nothing to say is never silence", () => {
	it("end_turn with only a thinking block (real adapter): retried once, then the controlled fallback (the reviewer's probe, inverted)", async () => {
		provider = new FakeProvider();
		await provider.start();
		provider.on(
			sseReply([
				messageStart(),
				thinkingStart(0),
				signatureDelta(0, "SIG"),
				blockStop(0),
				...messageEnd("end_turn"),
			]),
		);
		const llm = new AnthropicLlmClient({
			apiKey: "sk-test-LOOP-ROUND1", // gitleaks:allow (fake key)
			model: "claude-haiku-5-5",
			timeoutMs: 5000,
			baseURL: provider.baseURL,
			logger: { warn: () => undefined },
		});
		const { session, logged } = await sessionWith(llm);
		const events = await collect(
			session.handleInput({ kind: "speech", text: "What are your hours?" }),
		);
		expect(provider.seen).toHaveLength(2);
		// The controlled fallback speaks first (then takes a message).
		expect(said(events)[0]).toBe(APOLOGY);
		expect(fallbackEntry(logged)).toMatchObject({
			error_kind: "invalid_response",
			unusable_reason: "empty_reply",
		});
	});

	it("an empty reply then a real one: the retry's words are said, no fallback", async () => {
		const llm = scripted([
			answers([{ type: "done" }]),
			answers([
				{ type: "text_delta", text: "We open at nine." },
				{ type: "done" },
			]),
		]);
		const { session, logged } = await sessionWith(llm);
		const events = await collect(
			session.handleInput({ kind: "speech", text: "hours?" }),
		);
		expect(llm.requests).toHaveLength(2);
		expect(said(events)).toEqual(["We open at nine."]);
		expect(fallbackEntry(logged)).toBeUndefined();
	});

	it("an empty final round after the tool's own words were said is a normal end, not a failure", async () => {
		const llm = scripted([
			answers([
				{
					type: "tool_call",
					id: "toolu_1",
					name: "get_business_info",
					arguments: { topic: "hours" },
				},
				{ type: "done" },
			]),
			answers([{ type: "done" }]),
		]);
		const { session, logged } = await sessionWith(llm, {
			topics: { hours: { answer: "We open at nine." } },
		});
		const events = await collect(
			session.handleInput({ kind: "speech", text: "hours?" }),
		);
		expect(llm.requests).toHaveLength(2);
		expect(said(events)).toEqual(["We open at nine."]);
		expect(fallbackEntry(logged)).toBeUndefined();
	});
});

describe("MR-9 a max_tokens or context-window stop is not retried with the identical request", () => {
	it.each(["stop_max_tokens", "stop_context_window"] as const)(
		"%s: one request, then the controlled fallback naming it",
		async (reason) => {
			const llm = scripted([
				fails(reason),
				answers([
					{ type: "text_delta", text: "Never said." },
					{ type: "done" },
				]),
			]);
			const { session, logged } = await sessionWith(llm);
			const events = await collect(
				session.handleInput({ kind: "speech", text: "hello" }),
			);
			expect(llm.requests).toHaveLength(1);
			expect(said(events)[0]).toBe(APOLOGY);
			expect(fallbackEntry(logged)?.unusable_reason).toBe(reason);
		},
	);
});

describe("MR-11 provider_content does not outlive its turn", () => {
	const content = { provider: "test", data: { blocks: ["RAW-UNGUARDED"] } };
	const call = {
		id: "toolu_1",
		name: "get_business_info",
		arguments: { topic: "hours" },
	};

	it("History: closing the turn drops it; another turn's content is kept", () => {
		const history = new History();
		history.addCaller("hi");
		history.addAssistant("t1", "", [call], content);
		history.addAssistant("t2", "", [{ ...call, id: "toolu_2" }], content);
		history.closeTurn("t1");
		const [, first, second] = history.snapshot();
		expect(first && Object.hasOwn(first, "provider_content")).toBe(false);
		expect(second).toMatchObject({ provider_content: content });
	});

	it("History: rewriting the turn drops it", () => {
		const history = new History();
		history.addCaller("hi");
		history.addAssistant("t1", "Let me check.", [call], content);
		history.rewriteTurn("t1", "Let me", true);
		expect(JSON.stringify(history.snapshot())).not.toContain("RAW-UNGUARDED");
	});

	it("through a call: the next turn's request carries no earlier provider content", async () => {
		const llm = scripted([
			answers([
				{ type: "tool_call", ...call },
				{ type: "done", content },
			]),
			answers([
				{ type: "text_delta", text: "Nine to five." },
				{ type: "done" },
			]),
			answers([{ type: "text_delta", text: "Yes." }, { type: "done" }]),
		]);
		const { session } = await sessionWith(llm);
		await collect(session.handleInput({ kind: "speech", text: "hours?" }));
		await collect(session.handleInput({ kind: "speech", text: "Sunday too?" }));
		expect(llm.requests).toHaveLength(3);
		// Inside the turn it is still there (ME-7)...
		expect(JSON.stringify(llm.requests[1])).toContain("RAW-UNGUARDED");
		// ...and gone once the turn ended.
		expect(JSON.stringify(llm.requests[2])).not.toContain("RAW-UNGUARDED");
	});
});
