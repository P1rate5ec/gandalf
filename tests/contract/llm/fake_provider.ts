/**
 * Local fake of the provider's streaming Messages endpoint. Frames follow the
 * installed SDK's RawMessageStreamEvent types (node_modules/@anthropic-ai/sdk,
 * resources/messages/messages.d.ts): `event: <type>\ndata: <json>\n\n`.
 */
import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

export interface SeenRequest {
	url: string;
	headers: IncomingMessage["headers"];
	bodyText: string;
	body: Record<string, unknown>;
}

export type Handler = (
	req: SeenRequest,
	res: ServerResponse,
	raw: IncomingMessage,
) => void;

export class FakeProvider {
	readonly seen: SeenRequest[] = [];
	/** Resolves with true once a response's connection closed before the server ended it. */
	connectionClosedEarly: Promise<boolean> = Promise.resolve(false);
	private server: Server | undefined;
	private handler: Handler = (_req, res) => res.end();
	baseURL = "";

	async start(): Promise<void> {
		this.server = createServer((raw, res) => {
			const chunks: Buffer[] = [];
			raw.on("data", (c: Buffer) => chunks.push(c));
			raw.on("end", () => {
				const bodyText = Buffer.concat(chunks).toString("utf8");
				const seen: SeenRequest = {
					url: raw.url ?? "",
					headers: raw.headers,
					bodyText,
					body:
						bodyText === ""
							? {}
							: (JSON.parse(bodyText) as Record<string, unknown>),
				};
				this.seen.push(seen);
				this.connectionClosedEarly = new Promise((resolve) => {
					res.on("close", () => resolve(!res.writableFinished));
				});
				this.handler(seen, res, raw);
			});
		});
		await new Promise<void>((resolve) =>
			this.server?.listen(0, "127.0.0.1", resolve),
		);
		this.baseURL = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
	}

	on(handler: Handler): void {
		this.handler = handler;
	}

	async stop(): Promise<void> {
		this.server?.closeAllConnections();
		await new Promise<void>((resolve) => this.server?.close(() => resolve()));
	}
}

export function frame(event: Record<string, unknown>): string {
	return `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`;
}

export function startSse(res: ServerResponse): void {
	res.writeHead(200, {
		"content-type": "text/event-stream",
		"cache-control": "no-cache",
	});
}

export const messageStart = (input = 12): Record<string, unknown> => ({
	type: "message_start",
	message: {
		id: "msg_1",
		type: "message",
		role: "assistant",
		model: "fake-model",
		content: [],
		stop_reason: null,
		stop_sequence: null,
		usage: {
			input_tokens: input,
			output_tokens: 1,
			cache_creation_input_tokens: 0,
			cache_read_input_tokens: 0,
		},
	},
});

export const textStart = (index: number): Record<string, unknown> => ({
	type: "content_block_start",
	index,
	content_block: { type: "text", text: "" },
});

export const textDelta = (
	index: number,
	text: string,
): Record<string, unknown> => ({
	type: "content_block_delta",
	index,
	delta: { type: "text_delta", text },
});

export const toolStart = (
	index: number,
	id: string,
	name: string,
): Record<string, unknown> => ({
	type: "content_block_start",
	index,
	content_block: { type: "tool_use", id, name, input: {} },
});

export const jsonDelta = (
	index: number,
	partial_json: string,
): Record<string, unknown> => ({
	type: "content_block_delta",
	index,
	delta: { type: "input_json_delta", partial_json },
});

export const blockStop = (index: number): Record<string, unknown> => ({
	type: "content_block_stop",
	index,
});

export const messageEnd = (
	stop_reason: string,
	output = 7,
): Record<string, unknown>[] => [
	{
		type: "message_delta",
		delta: {
			stop_reason,
			stop_sequence: null,
			stop_details: null,
			container: null,
		},
		usage: {
			output_tokens: output,
			input_tokens: null,
			cache_creation_input_tokens: null,
			cache_read_input_tokens: null,
			output_tokens_details: null,
		},
	},
	{ type: "message_stop" },
];

/** message_start naming the model that serves the response (ME-10: the served-by signal). */
export const messageStartFrom = (
	model: string,
	input = 12,
): Record<string, unknown> => {
	const start = messageStart(input);
	return {
		...start,
		message: { ...(start.message as Record<string, unknown>), model },
	};
};

export const thinkingStart = (index: number): Record<string, unknown> => ({
	type: "content_block_start",
	index,
	content_block: { type: "thinking", thinking: "", signature: "" },
});

export const thinkingDelta = (
	index: number,
	thinking: string,
): Record<string, unknown> => ({
	type: "content_block_delta",
	index,
	delta: { type: "thinking_delta", thinking },
});

export const signatureDelta = (
	index: number,
	signature: string,
): Record<string, unknown> => ({
	type: "content_block_delta",
	index,
	delta: { type: "signature_delta", signature },
});

export const redactedThinkingStart = (
	index: number,
	data: string,
): Record<string, unknown> => ({
	type: "content_block_start",
	index,
	content_block: { type: "redacted_thinking", data },
});

/** A server-side fallback switch point (beta `server-side-fallback-2026-07-01`). */
export const fallbackStart = (
	index: number,
	from: string,
	to: string,
): Record<string, unknown> => ({
	type: "content_block_start",
	index,
	content_block: {
		type: "fallback",
		from: { model: from },
		to: { model: to },
		trigger: { type: "refusal" },
	},
});

/** message_delta and message_stop with any stop reason, stop details and usage. */
export function messageEndWith(options: {
	stop_reason: unknown;
	stop_details?: unknown;
	output_tokens?: number;
	thinking_tokens?: number;
	/** Per-attempt usage (server-side fallbacks): `{type, input_tokens, output_tokens, ...}`. */
	iterations?: Record<string, unknown>[];
}): Record<string, unknown>[] {
	return [
		{
			type: "message_delta",
			delta: {
				stop_reason: options.stop_reason,
				stop_sequence: null,
				stop_details: options.stop_details ?? null,
				container: null,
			},
			usage: {
				output_tokens: options.output_tokens ?? 7,
				input_tokens: null,
				cache_creation_input_tokens: null,
				cache_read_input_tokens: null,
				output_tokens_details:
					options.thinking_tokens === undefined
						? null
						: { thinking_tokens: options.thinking_tokens },
				...(options.iterations === undefined
					? {}
					: { iterations: options.iterations }),
			},
		},
		{ type: "message_stop" },
	];
}

/** An HTTP error whose provider message is the given text (to prove it is never echoed). */
export function httpErrorSaying(
	status: number,
	type: string,
	message: string,
): Handler {
	return (_req, res) => {
		res.writeHead(status, {
			"content-type": "application/json",
			"x-echo": message.replace(/[^\x20-\x7e]/g, " "),
		});
		res.end(JSON.stringify({ type: "error", error: { type, message } }));
	};
}

/** Reply with a complete SSE stream. */
export function sseReply(events: Record<string, unknown>[]): Handler {
	return (_req, res) => {
		startSse(res);
		for (const event of events) res.write(frame(event));
		res.end();
	};
}

export function httpError(status: number, type: string): Handler {
	return (_req, res) => {
		res.writeHead(status, { "content-type": "application/json" });
		res.end(
			JSON.stringify({
				type: "error",
				error: { type, message: "provider said no" },
			}),
		);
	};
}

/**
 * A response held behind a gate the test controls, so a test proves order instead of elapsed
 * time (a wall-clock bound fails under machine load alone). `received` resolves when the request
 * has reached the provider; `prelude` (if given) is written at once, the rest (`release`) only
 * when the test calls `open()`, and never into a connection already closed. `opened` says
 * whether the test has opened the gate yet.
 */
export interface HeldResponse {
	readonly handler: Handler;
	readonly received: Promise<void>;
	readonly opened: boolean;
	open(): void;
}

export function heldResponse(
	options: { prelude?: Handler; release?: Handler } = {},
): HeldResponse {
	let arrived: () => void = () => undefined;
	const received = new Promise<void>((resolve) => {
		arrived = resolve;
	});
	let opened = false;
	let release: () => void = () => undefined;
	const handler: Handler = (req, res, raw) => {
		options.prelude?.(req, res, raw);
		release = () => {
			if (!res.destroyed && !res.writableEnded)
				(options.release ?? ((_q, r) => r.end()))(req, res, raw);
		};
		if (opened) release();
		arrived();
	};
	return {
		handler,
		received,
		get opened() {
			return opened;
		},
		open() {
			opened = true;
			release();
		},
	};
}
