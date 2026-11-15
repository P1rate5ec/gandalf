import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, test } from "vitest";
import {
	gate,
	HELD_MODEL_TIMEOUT_MS,
	readLines,
	slowModel,
} from "./brain_spoken_support.js";
import {
	BRAIN_TOKEN,
	type BrainFixture,
	createBrainFixture,
	type Line,
} from "./brain_support.js";

let fx: BrainFixture;
// A failed test never leaves the model held: close() would wait on the open stream.
let openGate: () => void = () => {};
afterEach(async () => {
	openGate();
	await fx?.close();
});

describe("streaming over a real socket", () => {
	/**
	 * Order, not milliseconds: the model streams "Sure thing. W" and then waits at a gate the
	 * test holds shut. The lookahead (K-03) releases a sentence once the next text starts, so
	 * the "W" is what lets "Sure thing." go out. The first say line must reach the client
	 * while the turn cannot possibly have finished; only then is the gate opened. A server that
	 * held the response until the turn ended would never deliver it, and the test times out.
	 */
	test("the first say line arrives before the turn finishes", async () => {
		const held = gate();
		openGate = held.open;
		fx = await createBrainFixture({
			llm: slowModel(held.wait),
			llm_timeout_ms: HELD_MODEL_TIMEOUT_MS,
		});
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

		const res = await fetch(`${base}/v1/calls/${callId}/input`, {
			method: "POST",
			headers,
			body: JSON.stringify({ kind: "speech", text: "I need a quote" }),
		});
		expect(res.headers.get("content-type")).toContain("application/x-ndjson");
		const seen: Line[] = [];
		let firstSay: (line: Line) => void = () => {};
		const sawSay = new Promise<Line>((resolve) => {
			firstSay = resolve;
		});
		const reading = readLines(res, (line) => {
			seen.push(line);
			if (line.type === "say") firstSay(line);
		});
		let beforeRelease: string[] = [];
		try {
			const first = await Promise.race([
				sawSay,
				reading.then(() => {
					throw new Error("the turn stream ended before its first say line");
				}),
			]);
			expect(first.text).toBe("Sure thing.");
			beforeRelease = seen.map((l) => l.type);
		} finally {
			held.open();
		}
		await reading;
		// While the model was held: the first say line was in, the turn's end was not.
		expect(beforeRelease).toContain("say");
		expect(beforeRelease).not.toContain("turn_end");
		expect(seen.at(-1)?.type).toBe("turn_end");
		expect(seen.filter((l) => l.type === "say").map((l) => l.text)).toEqual([
			"Sure thing.",
			"Where is the job?",
		]);
	});
});
