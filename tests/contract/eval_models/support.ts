import { randomBytes } from "node:crypto";
import { inspect } from "node:util";
import { expect } from "vitest";
import {
	type RequestEstimate,
	type SpendGuard,
	type SpendOutcome,
	SpendRefused,
	type SpendRole,
} from "../../../src/evals/ports.js";
import type { Handler } from "../llm/fake_provider.js";

/**
 * A fake key, built at runtime from parts so no literal in the repository looks like a secret
 * to a scanner, and distinctive enough that finding it anywhere is a leak.
 */
export function fakeKey(): string {
	return ["fakeevalkey", randomBytes(12).toString("hex"), "zz"].join("_");
}

export function message(
	content: unknown[],
	stop_reason: string | null = "end_turn",
	extra: Record<string, unknown> = {},
): Record<string, unknown> {
	return {
		id: "msg_eval",
		type: "message",
		role: "assistant",
		model: "fake-model",
		content,
		stop_reason,
		stop_sequence: null,
		stop_details: null,
		usage: {
			input_tokens: 120,
			output_tokens: 40,
			cache_creation_input_tokens: 900,
			cache_read_input_tokens: 0,
		},
		...extra,
	};
}

/** A thinking block (empty, the default display) then the structured answer. */
export const answer = (json: unknown): unknown[] => [
	{ type: "thinking", thinking: "", signature: "sig" },
	{ type: "text", text: JSON.stringify(json) },
];

/**
 * The server-sent events a streaming request receives for a complete message: the same content,
 * stop reason and usage, framed as the installed SDK's RawMessageStreamEvent types.
 */
export function sseEventsOf(
	msg: Record<string, unknown>,
): Record<string, unknown>[] {
	const content = (msg.content ?? []) as Record<string, unknown>[];
	const usage = (msg.usage ?? {}) as Record<string, unknown>;
	const events: Record<string, unknown>[] = [
		{
			type: "message_start",
			message: {
				...msg,
				content: [],
				stop_reason: null,
				stop_sequence: null,
				stop_details: null,
				usage: { ...usage, output_tokens: 1 },
			},
		},
	];
	content.forEach((block, index) => {
		if (block.type === "thinking") {
			events.push(
				{
					type: "content_block_start",
					index,
					content_block: { type: "thinking", thinking: "", signature: "" },
				},
				{
					type: "content_block_delta",
					index,
					delta: {
						type: "signature_delta",
						signature: String(block.signature),
					},
				},
			);
		} else if (block.type === "text") {
			events.push(
				{
					type: "content_block_start",
					index,
					content_block: { type: "text", text: "" },
				},
				{
					type: "content_block_delta",
					index,
					delta: { type: "text_delta", text: String(block.text) },
				},
			);
		} else {
			events.push({ type: "content_block_start", index, content_block: block });
		}
		events.push({ type: "content_block_stop", index });
	});
	events.push(
		{
			type: "message_delta",
			delta: {
				stop_reason: msg.stop_reason ?? null,
				stop_sequence: null,
				stop_details: msg.stop_details ?? null,
				container: null,
			},
			usage: {
				output_tokens: usage.output_tokens,
				input_tokens: null,
				cache_creation_input_tokens: null,
				cache_read_input_tokens: null,
				output_tokens_details: null,
			},
		},
		{ type: "message_stop" },
	);
	return events;
}

/**
 * Answer with `body` as JSON; a successful message to a streaming request (`"stream": true`, as
 * the judge sends) is sent as the equivalent server-sent events instead.
 */
export function json(
	body: Record<string, unknown>,
	status = 200,
	headers: Record<string, string> = {},
): Handler {
	return (req, res) => {
		if (status === 200 && body.type === "message" && req.body.stream === true) {
			res.writeHead(200, {
				"content-type": "text/event-stream",
				"cache-control": "no-cache",
				...headers,
			});
			for (const event of sseEventsOf(body))
				res.write(
					`event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`,
				);
			res.end();
			return;
		}
		res.writeHead(status, { "content-type": "application/json", ...headers });
		res.end(JSON.stringify(body));
	};
}

export function errorBody(type: string): Record<string, unknown> {
	return { type: "error", error: { type, message: "provider said no" } };
}

/** Handlers in order; the last one repeats. */
export function sequence(handlers: Handler[]): Handler {
	let i = 0;
	return (req, res, raw) => {
		const h = handlers[Math.min(i, handlers.length - 1)] as Handler;
		i += 1;
		h(req, res, raw);
	};
}

export interface RecordingGuard extends SpendGuard {
	before: { role: SpendRole; estimate: RequestEstimate }[];
	after: { role: SpendRole; outcome: SpendOutcome }[];
}

export function recordingGuard(refuse = false): RecordingGuard {
	const before: RecordingGuard["before"] = [];
	const after: RecordingGuard["after"] = [];
	return {
		before,
		after,
		beforeRequest(role, estimate) {
			before.push({ role, estimate });
			if (refuse) throw new SpendRefused("budget stop: refused by the test");
		},
		afterRequest(role, outcome) {
			after.push({ role, outcome });
		},
	};
}

/** Sleeps recorded, not waited. */
export function fakeSleep(): {
	waits: number[];
	sleep: (ms: number, signal: AbortSignal) => Promise<void>;
} {
	const waits: number[] = [];
	return {
		waits,
		sleep: async (ms, signal) => {
			if (signal.aborted) throw new Error("aborted");
			waits.push(ms);
		},
	};
}

/** The key appears in none of these renderings of a value. */
export function expectNoKey(key: string, ...values: unknown[]): void {
	for (const value of values) {
		const renderings = [
			String(value),
			inspect(value, { depth: 8, showHidden: true }),
			JSON.stringify(value) ?? "",
			value instanceof Error ? String(value.stack) : "",
		];
		for (const text of renderings) expect(text).not.toContain(key);
	}
}

export async function rejection(run: Promise<unknown>): Promise<Error> {
	const error = await run.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(Error);
	return error as Error;
}
