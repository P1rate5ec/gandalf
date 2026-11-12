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
