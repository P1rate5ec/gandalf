import { z } from "zod";

/**
 * The brain's HTTP API as the carrier server uses it (route comment of src/http/brain/app.ts).
 * A copy of the contract, as any transport has: nothing is imported from the brain. Fields and
 * event types this server does not know are ignored, so the brain may add some. One deadline
 * per request, from sending it to its last byte; bodies and lines are bounded.
 */

export type BrainAction =
	| { readonly kind: "transfer"; readonly target_e164: string }
	| { readonly kind: "hangup" }
	| { readonly kind: "voicemail" }
	| { readonly kind: "collect_dtmf"; readonly max_digits: number };

export type BrainEvent =
	| {
			readonly type: "call";
			readonly call_id: string;
			readonly resumed: boolean;
	  }
	| { readonly type: "say"; readonly turn_id: string; readonly text: string }
	| { readonly type: "action"; readonly action: BrainAction }
	| { readonly type: "turn_end"; readonly turn_id: string }
	| { readonly type: "error" };

export type CallInput =
	| { readonly kind: "speech"; readonly text: string }
	| { readonly kind: "dtmf"; readonly digits: string }
	| { readonly kind: "silence" };

export interface SpokenReport {
	readonly turn_id: string;
	readonly text: string;
	readonly was_interrupted: boolean;
}

export type EndReason =
	| "caller_hangup"
	| "assistant_hangup"
	| "transferred"
	| "voicemail"
	| "provider_failure";

export interface BrainTextMessage {
	readonly conversation_id: string;
	readonly message_id: string;
	readonly from_e164: string;
	readonly text: string;
	readonly in_reply_to: string | null;
}

const textReply = z.looseObject({
	call_id: z.string().nullable(),
	turn_id: z.string().nullable(),
	replies: z.array(z.string().max(16_000)).max(20),
	ended: z.boolean(),
	stopped: z.boolean(),
});
export type BrainTextReply = z.infer<typeof textReply>;

/** `ended`: the brain answered that the call is over. `refused`: any other answer. */
export type BrainFailure = "unreachable" | "refused" | "ended" | "busy";

export class BrainError extends Error {
	constructor(
		readonly kind: BrainFailure,
		/** A fixed code or a status; never text the brain sent. */
		readonly detail: string,
	) {
		super(`brain ${kind}: ${detail}`);
		this.name = "BrainError";
	}
}

export interface BrainPort {
	ready(): Promise<boolean>;
	start(params: {
		readonly provider: string;
		readonly provider_call_id: string;
		readonly from_e164: string | null;
		readonly to_e164: string | null;
	}): Promise<{
		readonly call_id: string;
		readonly resumed: boolean;
		readonly events: AsyncIterable<BrainEvent>;
	}>;
	input(
		call_id: string,
		input: CallInput,
		spoken?: SpokenReport,
	): Promise<AsyncIterable<BrainEvent>>;
	spoken(call_id: string, report: SpokenReport): Promise<void>;
	transferResult(
		call_id: string,
		result: "connected" | "failed",
	): Promise<AsyncIterable<BrainEvent>>;
	end(call_id: string, reason: EndReason): Promise<void>;
	text(message: BrainTextMessage): Promise<BrainTextReply>;
}

const action = z.discriminatedUnion("kind", [
	z.looseObject({ kind: z.literal("transfer"), target_e164: z.string() }),
	z.looseObject({ kind: z.literal("hangup") }),
	z.looseObject({ kind: z.literal("voicemail") }),
	z.looseObject({
		kind: z.literal("collect_dtmf"),
		max_digits: z.number().int().min(1).max(32),
	}),
]);
const event = z.discriminatedUnion("type", [
	z.looseObject({
		type: z.literal("call"),
		call_id: z.uuid(),
		resumed: z.boolean().optional(),
	}),
	z.looseObject({
		type: z.literal("say"),
		turn_id: z.string().min(1).max(64),
		text: z.string(),
	}),
	z.looseObject({ type: z.literal("action"), action }),
	z.looseObject({
		type: z.literal("turn_end"),
		turn_id: z.string().min(1).max(64),
	}),
	z.looseObject({ type: z.literal("error") }),
]);
const KNOWN = new Set(["call", "say", "action", "turn_end", "error"]);

const MAX_BODY = 1024 * 1024;

export interface BrainClientOptions {
	readonly base_url: string;
	readonly token: string;
	readonly fetch_impl?: typeof fetch;
	readonly request_timeout_ms?: number;
	readonly ready_timeout_ms?: number;
}

/** An event line; undefined for a type this server does not know. */
function parseLine(line: string): BrainEvent | undefined {
	let value: unknown;
	try {
		value = JSON.parse(line);
	} catch {
		throw new BrainError("refused", "malformed_line");
	}
	const type = (value as { type?: unknown } | null)?.type;
	if (typeof type !== "string") throw new BrainError("refused", "no_type");
	if (!KNOWN.has(type)) return undefined;
	const parsed = event.safeParse(value);
	if (!parsed.success) throw new BrainError("refused", "invalid_event");
	const e = parsed.data;
	if (e.type === "call")
		return { type: "call", call_id: e.call_id, resumed: e.resumed === true };
	return e as BrainEvent;
}

async function* readLines(body: AsyncIterable<Uint8Array>) {
	const decoder = new TextDecoder("utf-8", { fatal: true });
	let rest = "";
	let total = 0;
	try {
		for await (const chunk of body) {
			total += chunk.length;
			if (total > MAX_BODY) throw new BrainError("refused", "too_large");
			rest += decoder.decode(chunk, { stream: true });
			let at = rest.indexOf("\n");
			for (; at !== -1; at = rest.indexOf("\n")) {
				const line = rest.slice(0, at);
				rest = rest.slice(at + 1);
				const parsed = parseLine(line);
				if (parsed !== undefined) yield parsed;
			}
		}
	} catch (error) {
		if (error instanceof BrainError) throw error;
		throw new BrainError("unreachable", "stream_broke");
	}
	if (rest !== "") throw new BrainError("unreachable", "stream_cut");
}

async function boundedJson(response: Response): Promise<unknown> {
	const text = await response.text();
	if (text.length > MAX_BODY) throw new BrainError("refused", "too_large");
	try {
		return JSON.parse(text);
	} catch {
		throw new BrainError("refused", "not_json");
	}
}

export class HttpBrain implements BrainPort {
	private readonly origin: string;
	private readonly request: typeof fetch;
	private readonly timeoutMs: number;
	private readonly readyMs: number;

	constructor(private readonly options: BrainClientOptions) {
		const url = new URL(options.base_url);
		if (
			!["http:", "https:"].includes(url.protocol) ||
			url.username !== "" ||
			url.password !== "" ||
			url.pathname !== "/" ||
			url.search !== ""
		)
			throw new TypeError("the brain's address must be a plain http(s) origin");
		if (options.token.trim() === "")
			throw new TypeError("the brain's token is required");
		this.origin = url.origin;
		this.request = options.fetch_impl ?? fetch;
		this.timeoutMs = options.request_timeout_ms ?? 30_000;
		this.readyMs = options.ready_timeout_ms ?? 2_000;
	}

	async ready(): Promise<boolean> {
		try {
			const answer = await this.send("GET", "/readyz", undefined, this.readyMs);
			await answer.body?.cancel();
			return answer.status === 200;
		} catch {
			return false;
		}
	}

	async start(params: Parameters<BrainPort["start"]>[0]) {
		const events = await this.stream("/v1/calls", params);
		const first = await events.next();
		if (first.done === true || first.value.type !== "call")
			throw new BrainError("refused", "no_call_line");
		return {
			call_id: first.value.call_id,
			resumed: first.value.resumed,
			events,
		};
	}

	input(call_id: string, input: CallInput, spoken?: SpokenReport) {
		return this.stream(
			`/v1/calls/${call_id}/input`,
			spoken === undefined ? input : { ...input, spoken },
		);
	}

	async spoken(call_id: string, report: SpokenReport): Promise<void> {
		const answer = await this.send(
			"POST",
			`/v1/calls/${call_id}/spoken`,
			report,
		);
		await answer.body?.cancel();
		if (answer.status !== 204)
			throw new BrainError("refused", String(answer.status));
	}

	transferResult(call_id: string, result: "connected" | "failed") {
		return this.stream(`/v1/calls/${call_id}/transfer-result`, { result });
	}

	async end(call_id: string, reason: EndReason): Promise<void> {
		const answer = await this.send("POST", `/v1/calls/${call_id}/end`, {
			reason,
		});
		await answer.body?.cancel();
		if (answer.status !== 200)
			throw new BrainError("refused", String(answer.status));
	}

	async text(message: BrainTextMessage): Promise<BrainTextReply> {
		const answer = await this.send("POST", "/v1/text/messages", {
			channel: "sms",
			...message,
		});
		if (answer.status !== 200) {
			await answer.body?.cancel();
			throw new BrainError("refused", String(answer.status));
		}
		const parsed = textReply.safeParse(await boundedJson(answer));
		if (!parsed.success) throw new BrainError("refused", "invalid_body");
		return parsed.data;
	}

	private async stream(
		path: string,
		body: unknown,
	): Promise<AsyncGenerator<BrainEvent>> {
		const answer = await this.send("POST", path, body);
		const type = answer.headers.get("content-type") ?? "";
		if (
			answer.status !== 200 ||
			!type.startsWith("application/x-ndjson") ||
			answer.body === null
		) {
			await answer.body?.cancel();
			const { status } = answer;
			if (status === 202 || status === 410 || status === 404)
				throw new BrainError("ended", String(status));
			throw new BrainError(status === 409 ? "busy" : "refused", String(status));
		}
		return readLines(answer.body as unknown as AsyncIterable<Uint8Array>);
	}

	private async send(
		method: "GET" | "POST",
		path: string,
		body: unknown,
		timeoutMs = this.timeoutMs,
	): Promise<Response> {
		try {
			return await this.request(`${this.origin}${path}`, {
				method,
				headers: {
					authorization: `Bearer ${this.options.token}`,
					...(body === undefined ? {} : { "content-type": "application/json" }),
				},
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
				redirect: "error",
				signal: AbortSignal.timeout(timeoutMs),
			});
		} catch {
			throw new BrainError("unreachable", "no_answer");
		}
	}
}
