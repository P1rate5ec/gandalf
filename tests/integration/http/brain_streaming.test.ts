import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, test } from "vitest";
import type { LlmClient, LlmEvent } from "../../../src/adapters/llm/port.js";
import { say } from "../../../src/adapters/llm/scripted.js";
import {
	BRAIN_TOKEN,
	type BrainFixture,
	createBrainFixture,
} from "./brain_support.js";

let fx: BrainFixture;
afterEach(async () => {
	await fx?.close();
});

const DELAY_MS = 400;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The first sentence and the first letter of the next one immediately, the rest only after
 * a delay. The lookahead (K-03) releases a sentence once the next text starts, so the "W"
 * is what lets "Sure thing." go out before the delay.
 */
const slowTail: LlmClient = {
	async *stream(): AsyncGenerator<LlmEvent> {
		for (const e of say("Sure thing. W").slice(0, -1)) yield e;
		await sleep(DELAY_MS);
		for (const e of say("here is the job?")) yield e;
	},
};

describe("streaming over a real socket", () => {
	test("the first say line arrives before the turn finishes", async () => {
		fx = await createBrainFixture({ llm: slowTail });
		await fx.app.listen({ host: "127.0.0.1", port: 0 });
		const { port } = fx.app.server.address() as AddressInfo;
		const base = `http://127.0.0.1:${port}`;
		const headers = {
			authorization: `Bearer ${BRAIN_TOKEN}`,
			"content-type": "application/json",
		};
		const start = await fetch(`${base}/v1/calls`, {
			method: "POST",
			headers,
			body: JSON.stringify({ provider: "t", provider_call_id: "s-1" }),
		});
		const startText = await start.text();
		const callId = String(JSON.parse(startText.split("\n")[0] ?? "{}").call_id);

		const t0 = performance.now();
		const res = await fetch(`${base}/v1/calls/${callId}/input`, {
			method: "POST",
			headers,
			body: JSON.stringify({ kind: "speech", text: "I need a quote" }),
		});
		expect(res.headers.get("content-type")).toContain("application/x-ndjson");
		const reader = res.body?.getReader();
		if (reader === undefined) throw new Error("no body");
		const decoder = new TextDecoder();
		let buffer = "";
		const seen: { type: string; text?: string; at: number }[] = [];
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			let nl = buffer.indexOf("\n");
			while (nl >= 0) {
				const line = buffer.slice(0, nl);
				buffer = buffer.slice(nl + 1);
				if (line !== "")
					seen.push({ ...JSON.parse(line), at: performance.now() - t0 });
				nl = buffer.indexOf("\n");
			}
		}
		const firstSay = seen.find((l) => l.type === "say");
		const turnEnd = seen.find((l) => l.type === "turn_end");
		expect(firstSay?.text).toBe("Sure thing.");
		expect(turnEnd).toBeDefined();
		expect(firstSay?.at).toBeLessThan(DELAY_MS * 0.6);
		expect((turnEnd?.at ?? 0) - (firstSay?.at ?? 0)).toBeGreaterThan(
			DELAY_MS * 0.6,
		);
		expect(seen.filter((l) => l.type === "say").map((l) => l.text)).toEqual([
			"Sure thing.",
			"Where is the job?",
		]);
	});
});
