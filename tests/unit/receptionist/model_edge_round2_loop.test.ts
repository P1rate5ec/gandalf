/**
 * Model edge, fix round 2: the re-reviewer's loop probes (review_probe_loop_r2.test.ts), which
 * pass at 3a83231, adopted as regression tests for MR-3: a reply with nothing audible is not a
 * clean end of the caller's turn.
 */
import { afterEach, describe, expect, it } from "vitest";
import { AnthropicLlmClient } from "../../../src/adapters/llm/anthropic.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import { createCallSession } from "../../../src/receptionist/call_session.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import {
	blockStop,
	FakeProvider,
	messageEnd,
	messageStart,
	signatureDelta,
	sseReply,
	textDelta,
	textStart,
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

let h: Harness | undefined;
let provider: FakeProvider | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
	await provider?.stop();
	provider = undefined;
});

async function sessionFor(p: FakeProvider) {
	const llm = new AnthropicLlmClient({
		apiKey: "sk-test-LOOP-ROUND2", // gitleaks:allow (fake key)
		model: "claude-haiku-5-5",
		timeoutMs: 5000,
		baseURL: p.baseURL,
		logger: { warn: () => undefined },
	});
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
			provider_call_id: "model-edge-round2",
			from_e164: null,
			to_e164: null,
			is_simulated: true,
		},
	);
}

async function turn(reply: ReturnType<typeof sseReply>) {
	provider = new FakeProvider();
	await provider.start();
	provider.on(reply);
	const session = await sessionFor(provider);
	await collect(session.greet());
	return collect(
		session.handleInput({ kind: "speech", text: "What are your hours?" }),
	);
}

describe("MR-3 regression: nothing audible is not a clean end", () => {
	it("a thinking-only end_turn, twice: two requests, then the controlled fallback speaks", async () => {
		const events = await turn(
			sseReply([
				messageStart(),
				thinkingStart(0),
				signatureDelta(0, "S"),
				blockStop(0),
				...messageEnd("end_turn"),
			]),
		);
		expect(provider?.seen).toHaveLength(2);
		expect(said(events).join(" ").trim().length).toBeGreaterThan(0);
	});

	it("a whitespace-only reply, twice: two requests, then the controlled fallback speaks", async () => {
		const events = await turn(
			sseReply([
				messageStart(),
				textStart(0),
				textDelta(0, " \n "),
				blockStop(0),
				...messageEnd("end_turn"),
			]),
		);
		expect(provider?.seen).toHaveLength(2);
		expect(said(events).join(" ").trim().length).toBeGreaterThan(0);
	});
});
