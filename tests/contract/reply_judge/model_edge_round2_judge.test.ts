/**
 * Model edge, fix round 2, the reply check's side of MR2-1: the check reports which model served
 * a fallback response, and the meter charges that model when it is outside the chain (its price
 * if listed, else the whole reservation, with a warning naming it and no content); inside the
 * chain the dearest rate stays. Proven against a local fake provider only.
 */
import type { ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { AnthropicReplyJudge } from "../../../src/adapters/reply_judge/anthropic.js";
import type { ReplyJudgeUsage } from "../../../src/adapters/reply_judge/port.js";
import {
	MeteredReplyJudge,
	replyJudgeEstimate,
} from "../../../src/evals/metered.js";
import type { SpendGuard, SpendOutcome } from "../../../src/evals/ports.js";
import { FakeProvider, type Handler } from "../llm/fake_provider.js";

const KEY = "sk-test-JUDGE-ROUND2"; // gitleaks:allow (fake key)
const REQUESTED = "claude-opus-5-5";

let provider: FakeProvider;
beforeEach(async () => {
	provider = new FakeProvider();
	await provider.start();
});
afterEach(async () => {
	await provider.stop();
});

const json =
	(body: unknown): Handler =>
	(_req, res: ServerResponse) => {
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify(body));
	};

/** A fallback-served verdict: two billed attempts, the second serving. */
const served = (options: { model?: string; entryModel?: string }) => ({
	id: "m",
	type: "message",
	role: "assistant",
	...(options.model === undefined ? {} : { model: options.model }),
	content: [
		{ type: "thinking", thinking: "", signature: "S" },
		{ type: "text", text: '{"verdict":"agreed"}' },
	],
	stop_reason: "end_turn",
	stop_sequence: null,
	usage: {
		input_tokens: 40,
		output_tokens: 30,
		iterations: [
			{ type: "message", input_tokens: 40, output_tokens: 0 },
			{
				type: "fallback_message",
				input_tokens: 40,
				output_tokens: 30,
				...(options.entryModel === undefined
					? {}
					: { model: options.entryModel }),
			},
		],
	},
});

const judge = () =>
	new AnthropicReplyJudge({
		apiKey: KEY,
		model: REQUESTED,
		timeoutMs: 5000,
		baseURL: provider.baseURL,
		logger: { warn: () => undefined },
	});
const input = { read_back: "Tuesday at ten?", reply: "Yes." };

async function meteredCheck(body: unknown) {
	provider.on(json(body));
	const outcomes: SpendOutcome[] = [];
	const warnings: Record<string, unknown>[] = [];
	const spend: SpendGuard = {
		beforeRequest: () => undefined,
		afterRequest: (_r, o) => outcomes.push(o),
	};
	const m = new MeteredReplyJudge(judge(), REQUESTED, spend, {
		logger: { warn: (fields) => warnings.push(fields) },
	});
	const judgement = await m.judge(input, new AbortController().signal);
	return { outcomes, warnings, judgement };
}

const chargedModel = (o: SpendOutcome | undefined): string | undefined =>
	o?.kind === "usage" ? o.usage.model : undefined;

describe("MR2-1, the reply check: the serving model is reported and charged", () => {
	test("the adapter reports the serving model a fallback names (the response's model, else the iterations entry)", async () => {
		const seen: ReplyJudgeUsage[] = [];
		provider.on(json(served({ model: "claude-fable-5-2" })));
		await judge().judge(input, new AbortController().signal, {
			usage: (u) => seen.push(u),
		});
		provider.on(json(served({ entryModel: "claude-fable-5-2" })));
		await judge().judge(input, new AbortController().signal, {
			usage: (u) => seen.push(u),
		});
		expect(seen.map((u) => u.served_model)).toEqual([
			"claude-fable-5-2",
			"claude-fable-5-2",
		]);
		expect(seen.every((u) => u.served_by_fallback)).toBe(true);
	});

	test("Fable 5.2 serving an Opus 5.5 check is charged at Fable 5.2, with a warning naming it", async () => {
		const { outcomes, warnings, judgement } = await meteredCheck(
			served({ model: "claude-fable-5-2" }),
		);
		expect(judgement).toEqual({ verdict: "agreed", failed: false });
		expect(chargedModel(outcomes[0])).toBe("claude-fable-5-2");
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toMatchObject({
			requested_model: REQUESTED,
			served_model: "claude-fable-5-2",
		});
		expect(JSON.stringify(warnings)).not.toContain("agreed");
		expect(JSON.stringify(warnings)).not.toContain("Tuesday");
	});

	test("a serving model inside the chain is still charged at the chain's dearest rate, with no warning", async () => {
		const dearest = replyJudgeEstimate(REQUESTED, input).model;
		const { outcomes, warnings } = await meteredCheck(
			served({ model: "claude-opus-4-8" }),
		);
		expect(chargedModel(outcomes[0])).toBe(dearest);
		expect(warnings).toHaveLength(0);
	});

	test("an unpriced serving model outside the chain is charged the whole reservation, with a warning", async () => {
		const estimate = replyJudgeEstimate(REQUESTED, input);
		const { outcomes, warnings } = await meteredCheck(
			served({ model: "claude-unlisted-9" }),
		);
		expect(outcomes).toEqual([{ kind: "unknown", estimate }]);
		expect(warnings[0]).toMatchObject({ served_model: "claude-unlisted-9" });
	});

	test("a fallback with no serving model named is charged the whole reservation, with a warning", async () => {
		const estimate = replyJudgeEstimate(REQUESTED, input);
		const { outcomes, warnings } = await meteredCheck(served({}));
		expect(outcomes).toEqual([{ kind: "unknown", estimate }]);
		expect(warnings[0]).toMatchObject({ served_model: null });
	});
});
