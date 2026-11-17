/**
 * Model edge, fix round 1 (the implementer's item 6): the evaluation providers' SDK client is
 * built with the SDK's own logging off, as both receptionist adapters are. With ANTHROPIC_LOG=debug
 * in the environment the SDK would otherwise print each request (URL, options, body) and response
 * to the console; nothing of it may appear.
 */
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AnthropicEvalRequester } from "../../../src/adapters/eval_models/anthropic_request.js";
import { FakeProvider } from "../llm/fake_provider.js";
import { fakeKey, json, message, recordingGuard } from "./support.js";

let provider: FakeProvider;
beforeEach(async () => {
	provider = new FakeProvider();
	await provider.start();
});
afterEach(async () => {
	vi.unstubAllEnvs();
	await provider.stop();
});

describe("the evaluation requester's SDK client logs nothing", () => {
	test.each([false, true])(
		"stream %s: with ANTHROPIC_LOG=debug no line reaches the console",
		async (stream) => {
			vi.stubEnv("ANTHROPIC_LOG", "debug");
			const key = fakeKey();
			const lines: string[] = [];
			const spies = (["log", "debug", "info", "warn", "error"] as const).map(
				(m) =>
					vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
						lines.push(args.map((a) => inspect(a, { depth: 5 })).join(" "));
					}),
			);
			try {
				provider.on(
					json(message([{ type: "text", text: "RESPONSE-MARKER-4410" }])),
				);
				const requester = new AnthropicEvalRequester({
					apiKey: key,
					timeoutMs: 5000,
					maxRetries: 0,
					baseURL: provider.baseURL,
					stream,
				});
				await requester
					.send(
						"caller",
						{
							model: "fake-model",
							max_tokens: 16,
							system: "SYSTEM-MARKER-4410",
							messages: [{ role: "user", content: "hi" }],
						},
						recordingGuard(),
						new AbortController().signal,
					)
					.catch(() => undefined);
			} finally {
				for (const spy of spies) spy.mockRestore();
			}
			expect(provider.seen).toHaveLength(1);
			expect(lines).toEqual([]);
			expect(lines.join("\n")).not.toContain(key);
		},
	);
});
