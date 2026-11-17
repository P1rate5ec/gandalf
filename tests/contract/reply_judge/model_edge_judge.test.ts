/**
 * Model-edge task for the reply check (ME-1, ME-2, ME-3, ME-9, ME-10): the judge sends no
 * sampling parameter, sets thinking and effort per model from configuration, has room for its
 * reasoning, reads its verdict from schema-constrained output, and counts nothing but exactly one
 * valid verdict. Proven against a local fake provider only.
 */
import type { ServerResponse } from "node:http";
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { ModelEffort } from "../../../src/adapters/llm/port.js";
import { AnthropicReplyJudge } from "../../../src/adapters/reply_judge/anthropic.js";
import {
	REPLY_JUDGE_MAX_TOKENS,
	type ReplyJudgement,
} from "../../../src/adapters/reply_judge/port.js";
import {
	FakeProvider,
	type Handler,
	httpErrorSaying,
} from "../llm/fake_provider.js";

const API_KEY = "sk-test-JUDGE-EDGE-KEY-771"; // gitleaks:allow (fake key for leak assertions)
const KNOWN = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];
const SAMPLING = ["temperature", "top_p", "top_k"];
const VERDICT_SCHEMA = {
	type: "object",
	properties: {
		verdict: {
			type: "string",
			enum: ["agreed", "declined", "changed", "unclear"],
		},
	},
	required: ["verdict"],
	additionalProperties: false,
};

interface Warned {
	obj: Record<string, unknown>;
	msg: string;
}
let provider: FakeProvider;
let warnings: Warned[];
beforeEach(async () => {
	provider = new FakeProvider();
	warnings = [];
	await provider.start();
});
afterEach(async () => {
	await provider.stop();
});

function judge(
	model = "claude-haiku-5-5",
	extra: { effort?: ModelEffort; refusalFallbacks?: boolean } = {},
): AnthropicReplyJudge {
	return new AnthropicReplyJudge({
		apiKey: API_KEY,
		model,
		timeoutMs: 5000,
		baseURL: provider.baseURL,
		...(extra.effort === undefined ? {} : { effort: extra.effort }),
		...(extra.refusalFallbacks === undefined
			? {}
			: { refusalFallbacks: extra.refusalFallbacks }),
		logger: { warn: (obj, msg) => warnings.push({ obj, msg }) },
	});
}

function message(
	content: unknown[],
	stop_reason: unknown = "end_turn",
	model = "claude-haiku-5-5",
): Record<string, unknown> {
	return {
		id: "msg_judge",
		type: "message",
		role: "assistant",
		model,
		content,
		stop_reason,
		stop_sequence: null,
		usage: { input_tokens: 40, output_tokens: 30 },
	};
}
const text = (t: string) => ({ type: "text", text: t });
const verdictText = (v: string) => text(JSON.stringify({ verdict: v }));
const thinking = { type: "thinking", thinking: "", signature: "SIG" };

function json(body: unknown, status = 200): Handler {
	return (_req, res: ServerResponse) => {
		res.writeHead(status, { "content-type": "application/json" });
		res.end(typeof body === "string" ? body : JSON.stringify(body));
	};
}

async function ask(j = judge()): Promise<ReplyJudgement> {
	return j.judge(
		{ read_back: "Tuesday at ten, is that right?", reply: "Yes." },
		new AbortController().signal,
	);
}
const body = (i = 0) => provider.seen[i]?.body as Record<string, unknown>;
const BAD = { verdict: "unclear", failed: true, failure_kind: "bad_answer" };

describe("ME-1 the judge sends no sampling parameter", () => {
	test.each([...KNOWN, "judge-model"])("%s", async (model) => {
		provider.on(json(message([verdictText("agreed")])));
		await ask(judge(model));
		for (const key of SAMPLING) expect(Object.hasOwn(body(), key)).toBe(false);
	});
});

describe("ME-2 thinking and effort, per model (table)", () => {
	test.each([
		["claude-opus-5-5", true],
		["claude-sonnet-5-5", true],
		["claude-haiku-5-5", false],
	] as const)(
		"%s: adaptive thinking, low effort, the verdict schema; fallbacks %s",
		async (model, fallbacks) => {
			provider.on(json(message([verdictText("agreed")], "end_turn", model)));
			expect(await ask(judge(model))).toEqual({
				verdict: "agreed",
				failed: false,
			});
			const b = body();
			expect(b.model).toBe(model);
			expect(b.thinking).toEqual({ type: "adaptive" });
			expect(b.output_config).toEqual({
				effort: "low",
				format: { type: "json_schema", schema: VERDICT_SCHEMA },
			});
			expect(Object.hasOwn(b, "tool_choice")).toBe(false);
			expect(Object.hasOwn(b, "tools")).toBe(false);
			expect(b.fallbacks).toEqual(fallbacks ? "default" : undefined);
			expect(
				String(provider.seen[0]?.headers["anthropic-beta"] ?? "").includes(
					"server-side-fallback-2026-07-01",
				),
			).toBe(fallbacks);
			expect(warnings).toEqual([]);
		},
	);

	test("the configured effort is sent", async () => {
		provider.on(json(message([verdictText("agreed")])));
		await ask(judge("claude-haiku-5-5", { effort: "medium" }));
		expect((body().output_config as { effort: string }).effort).toBe("medium");
	});

	test("an unknown model: the conservative shape (no thinking, no effort, no schema) and one warning", async () => {
		provider.on(json(message([text("agreed")], "end_turn", "judge-model")));
		const j = judge("judge-model");
		expect(await ask(j)).toEqual({ verdict: "agreed", failed: false });
		await ask(j);
		for (const key of ["thinking", "output_config", "fallbacks", ...SAMPLING])
			expect(Object.hasOwn(body(), key)).toBe(false);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]?.obj).toMatchObject({
			event: "model_unknown_conservative_request",
			model: "judge-model",
		});
	});

	test("the effort default is low, the timeout and retries are explicit", () => {
		expect(judge().toJSON()).toMatchObject({
			effort: "low",
			timeout_ms: 5000,
			max_retries: 0,
		});
		expect(JSON.stringify(judge())).not.toContain(API_KEY);
	});
});

describe("ME-3 room for reasoning; only exactly one valid verdict counts", () => {
	test.each([...KNOWN, "judge-model"])(
		"%s: max_tokens is the judge's sized limit, not 5",
		async (model) => {
			provider.on(json(message([verdictText("agreed")])));
			await ask(judge(model));
			expect(body().max_tokens).toBe(REPLY_JUDGE_MAX_TOKENS);
			expect(REPLY_JUDGE_MAX_TOKENS).toBeGreaterThanOrEqual(1024);
		},
	);

	test.each(["agreed", "declined", "changed", "unclear"])(
		"a structured verdict %s after reasoning blocks counts",
		async (verdict) => {
			provider.on(
				json(
					message([
						thinking,
						{ type: "redacted_thinking", data: "R" },
						verdictText(verdict),
					]),
				),
			);
			expect(await ask()).toEqual({ verdict, failed: false });
		},
	);

	test.each([
		["a bare word, not the schema", [text("agreed")]],
		["an extra key", [text('{"verdict":"agreed","sure":true}')]],
		["a word outside the set", [text('{"verdict":"maybe"}')]],
		["a non-string verdict", [text('{"verdict":1}')]],
		["an array", [text('["agreed"]')]],
		["truncated JSON", [text('{"verdict":"agr')]],
		["two text blocks", [verdictText("agreed"), verdictText("agreed")]],
		["reasoning only", [thinking]],
		["no content", []],
		[
			"a tool call beside the verdict",
			[
				verdictText("agreed"),
				{ type: "tool_use", id: "t", name: "x", input: {} },
			],
		],
		[
			"an unknown block beside the verdict",
			[verdictText("agreed"), { type: "mystery" }],
		],
	])(
		"%s: cannot tell (bad_answer), never agreement",
		async (_label, content) => {
			provider.on(json(message(content)));
			expect(await ask()).toEqual(BAD);
		},
	);

	test.each([
		"max_tokens",
		"refusal",
		"pause_turn",
		"model_context_window_exceeded",
		"tool_use",
		null,
		"something_new",
	])("stop %j with a valid verdict: cannot tell", async (stop) => {
		provider.on(json(message([verdictText("agreed")], stop)));
		expect(await ask()).toEqual(BAD);
	});

	test("an unknown model's one-word answer is still read by block type: reasoning blocks are skipped", async () => {
		provider.on(json(message([thinking, text("declined")])));
		expect(await ask(judge("judge-model"))).toEqual({
			verdict: "declined",
			failed: false,
		});
	});
});

describe("ME-9 provider errors: one request, a fixed kind, nothing leaked", () => {
	const LEAK = `${API_KEY} Tuesday at ten x-api-key`;
	test.each([
		[400, "invalid_request_error"],
		[401, "authentication_error"],
		[403, "permission_error"],
		[404, "not_found_error"],
		[413, "request_too_large"],
		[429, "rate_limit_error"],
		[500, "api_error"],
		[529, "overloaded_error"],
	])(
		"HTTP %i: provider_error, asked once, no provider text",
		async (status, type) => {
			provider.on(httpErrorSaying(status, type, LEAK));
			const result = await ask();
			expect(result).toEqual({
				verdict: "unclear",
				failed: true,
				failure_kind: "provider_error",
			});
			expect(provider.seen).toHaveLength(1);
			expect(inspect(result, { depth: null })).not.toContain("Tuesday");
		},
	);

	test("HTTP 408 is a timeout", async () => {
		provider.on(httpErrorSaying(408, "timeout_error", LEAK));
		expect((await ask()).failure_kind).toBe("timeout");
	});
});

describe("ME-10 server-side refusal fallback for the judge", () => {
	test("off by configuration: no fallbacks, no beta header", async () => {
		provider.on(json(message([verdictText("agreed")])));
		await ask(judge("claude-opus-5-5", { refusalFallbacks: false }));
		expect(Object.hasOwn(body(), "fallbacks")).toBe(false);
		expect(provider.seen[0]?.headers["anthropic-beta"]).toBeUndefined();
	});

	test("a verdict served by a fallback model counts, and the switch is logged by model ids only", async () => {
		provider.on(
			json(
				message(
					[
						{
							type: "fallback",
							from: { model: "claude-opus-5-5" },
							to: { model: "claude-opus-5" },
							trigger: { type: "refusal" },
						},
						verdictText("changed"),
					],
					"end_turn",
					"claude-opus-5",
				),
			),
		);
		expect(await ask(judge("claude-opus-5-5"))).toEqual({
			verdict: "changed",
			failed: false,
		});
		expect(warnings.map((w) => w.obj)).toEqual([
			{
				event: "model_served_by_fallback",
				requested_model: "claude-opus-5-5",
				served_model: "claude-opus-5",
			},
		]);
	});

	test("a refusal at the end of the chain: cannot tell", async () => {
		provider.on(
			json(
				message(
					[
						{
							type: "fallback",
							from: { model: "claude-opus-5-5" },
							to: { model: "claude-opus-5" },
							trigger: { type: "refusal" },
						},
					],
					"refusal",
				),
			),
		);
		expect(await ask(judge("claude-opus-5-5"))).toEqual(BAD);
	});
});
