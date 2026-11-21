import type { z } from "zod";
import {
	BrainContractError,
	BrainRefusedError,
	type ContractReason,
} from "./errors.js";
import {
	bodyOf,
	type Exchange,
	openExchange,
	readJsonBody,
} from "./exchange.js";
import {
	DEFAULT_NDJSON_LIMITS,
	type NdjsonLimits,
	readNdjson,
} from "./ndjson_reader.js";
import type {
	BrainTransport,
	CallerInput,
	FetchLike,
	RequestOptions,
	SpokenReport,
	StartCallParams,
	StartedCall,
	Timer,
	TurnStream,
} from "./transport.js";
import {
	type CallEndReason,
	type CallSummary,
	callSummary,
	health,
	namedCode,
	parseBody,
	parseEvent,
	type Readiness,
	readiness,
	refusalBody,
	refusalKind,
	type WireEventType,
} from "./wire.js";

export type * from "./transport.js"; // the port's types, for callers that build a client

/**
 * The transport port (transport.ts) over fetch. An audio transport and the text robot
 * (robot_caller.ts) use the same client.
 *
 * - The bearer token is given by the caller of the constructor; this module reads no
 *   environment variable and puts the token in one header and nowhere else.
 * - Every answer is checked against the documented contract (wire.ts). Anything else is a
 *   BrainContractError; a documented refusal is a BrainRefusedError; no answer is a
 *   BrainTransportError. Nothing is skipped and nothing is retried here.
 * - Every request has one deadline, from sending it to reading its last byte, kept by an
 *   injected timer (exchange.ts); bodies are bounded in size.
 * - A stream is read to its end. `return()` (a `for await` that breaks does this) gives it up
 *   and releases the connection, but the brain keeps the call locked until the turn is over
 *   and loses what was said of it (docs/runbooks/voice_loop.md, "What a transport must do
 *   today"): give a stream up only when the call is being abandoned, and then call `end`.
 * - The client checks each line and where a `call` or `spoken_report_refused` line may stand;
 *   the order of a whole turn (one turn, one `turn_end`, nothing after) is turn_listener.ts.
 */

const realTimer: Timer = {
	set: (ms, run) => setTimeout(run, ms),
	clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

export interface BrainClientOptions {
	/** The brain's origin, for example http://127.0.0.1:4300: no path, query or credentials. */
	base_url: string;
	token: string;
	fetch?: FetchLike;
	timer?: Timer;
	/** One request, from sending it to its last byte read. A streamed turn is one request. */
	request_timeout_ms?: number;
	limits?: NdjsonLimits;
}

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

const TURN_TYPES: ReadonlySet<WireEventType> = new Set([
	"say",
	"action",
	"turn_end",
	"error",
]);
/** Which line may stand where in a stream: a reason when it may not. */
type Allow = (type: WireEventType, index: number) => ContractReason | undefined;
const turnOnly: Allow = (type) =>
	TURN_TYPES.has(type) ? undefined : "unexpected_event";
const startLines: Allow = (type, index) =>
	index === 0
		? type === "call"
			? undefined
			: "missing_call_line"
		: turnOnly(type, index);
const inputLines: Allow = (type, index) =>
	type === "spoken_report_refused" && index === 0
		? undefined
		: turnOnly(type, index);

function originOf(base_url: string): string {
	let url: URL;
	try {
		url = new URL(base_url);
	} catch {
		throw new TypeError("base_url is not a URL");
	}
	const plain =
		(url.protocol === "http:" || url.protocol === "https:") &&
		url.username === "" &&
		url.password === "" &&
		url.search === "" &&
		url.hash === "" &&
		(url.pathname === "/" || url.pathname === "");
	if (!plain)
		throw new TypeError(
			"base_url must be an http or https origin with no credentials, path or query",
		);
	return url.origin;
}

export class BrainClient implements BrainTransport {
	readonly #origin: string;
	readonly #token: string;
	readonly #fetch: FetchLike;
	readonly #timer: Timer;
	readonly #timeoutMs: number;
	readonly #limits: NdjsonLimits;

	constructor(options: BrainClientOptions) {
		this.#origin = originOf(options.base_url);
		if (typeof options.token !== "string" || options.token.trim() === "")
			throw new TypeError("a bearer token is required");
		this.#token = options.token;
		this.#fetch = options.fetch ?? ((url, init) => fetch(url, init));
		this.#timer = options.timer ?? realTimer;
		this.#timeoutMs = options.request_timeout_ms ?? DEFAULT_REQUEST_TIMEOUT_MS;
		this.#limits = options.limits ?? DEFAULT_NDJSON_LIMITS;
	}

	async startCall(
		params: StartCallParams,
		options?: RequestOptions,
	): Promise<StartedCall> {
		const events = await this.#stream(
			await this.#open("POST", "/v1/calls", params, options),
			startLines,
		);
		const first = await events.next();
		if (first.done === true || first.value.type !== "call") {
			await events.return?.();
			throw new BrainContractError("missing_call_line");
		}
		return {
			call_id: first.value.call_id,
			resumed: first.value.resumed === true,
			events,
		};
	}

	async input(
		callId: string,
		input: CallerInput,
		options?: RequestOptions & { spoken?: SpokenReport },
	): Promise<TurnStream> {
		const body =
			options?.spoken === undefined
				? input
				: { ...input, spoken: options.spoken };
		return this.#stream(
			await this.#open("POST", this.#call(callId, "input"), body, options),
			inputLines,
		);
	}

	async spoken(
		callId: string,
		report: SpokenReport,
		options?: RequestOptions,
	): Promise<void> {
		const exchange = await this.#open(
			"POST",
			this.#call(callId, "spoken"),
			report,
			options,
		);
		if (exchange.response.status !== 204) throw await this.#refused(exchange);
		exchange.close();
	}

	async transferResult(
		callId: string,
		result: "connected" | "failed",
		options?: RequestOptions,
	): Promise<TurnStream> {
		return this.#stream(
			await this.#open(
				"POST",
				this.#call(callId, "transfer-result"),
				{ result },
				options,
			),
			turnOnly,
		);
	}

	async end(
		callId: string,
		reason: CallEndReason,
		options?: RequestOptions,
	): Promise<CallSummary> {
		const exchange = await this.#open(
			"POST",
			this.#call(callId, "end"),
			{ reason },
			options,
		);
		return this.#json(exchange, callSummary, [200]);
	}

	/** Liveness. Public on the brain, so no token is sent. */
	async healthz(options?: RequestOptions): Promise<void> {
		const exchange = await this.#open(
			"GET",
			"/healthz",
			undefined,
			options,
			false,
		);
		await this.#json(exchange, health, [200]);
	}

	/** Readiness: the brain's answer whether it says ready (200) or unavailable (503). */
	async readyz(options?: RequestOptions): Promise<Readiness> {
		const exchange = await this.#open("GET", "/readyz", undefined, options);
		return this.#json(exchange, readiness, [200, 503]);
	}

	#call(callId: string, route: string): string {
		return `/v1/calls/${encodeURIComponent(callId)}/${route}`;
	}

	#open(
		method: "GET" | "POST",
		path: string,
		body: unknown,
		options: RequestOptions | undefined,
		authorized = true,
	): Promise<Exchange> {
		const headers: Record<string, string> = {};
		if (authorized) headers.authorization = `Bearer ${this.#token}`;
		if (body !== undefined) headers["content-type"] = "application/json";
		return openExchange(
			{ fetch: this.#fetch, timer: this.#timer, timeout_ms: this.#timeoutMs },
			{
				method,
				url: `${this.#origin}${path}`,
				headers,
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
				signal: options?.signal,
			},
		);
	}

	/** The body as JSON, bounded; undefined when it is not JSON. */
	#body(exchange: Exchange): Promise<unknown> {
		return readJsonBody(exchange, this.#limits.max_response_bytes);
	}

	async #json<T>(
		exchange: Exchange,
		schema: z.ZodType<T>,
		statuses: readonly number[],
	): Promise<T> {
		const { status } = exchange.response;
		const value = await this.#body(exchange);
		if (statuses.includes(status)) {
			const parsed = schema.safeParse(value);
			if (parsed.success) return parsed.data;
			// A 200 that is not the documented body is a contract error; a 503 may be a refusal.
			if (status === 200) return parseBody(schema, value);
		}
		throw this.#refusal(exchange.response, value);
	}

	async #refused(exchange: Exchange): Promise<Error> {
		return this.#refusal(exchange.response, await this.#body(exchange));
	}

	/**
	 * The typed error for an answer that is not the success the route documents. A code is put
	 * in a message only when the contract lists it; whatever else the server sent is not echoed.
	 */
	#refusal(response: Response, value: unknown): Error {
		const { status } = response;
		const body = refusalBody.safeParse(value);
		if (!body.success)
			return new BrainContractError("unexpected_status", `${status}`);
		const { code } = body.data;
		const kind = refusalKind(status, code);
		if (kind === undefined)
			return new BrainContractError(
				"unexpected_status",
				`${status} ${namedCode(code)}`,
			);
		const retry = Number(response.headers.get("retry-after") ?? "");
		return new BrainRefusedError(
			kind,
			status,
			code,
			...(Number.isInteger(retry) && retry > 0 ? [retry] : []),
		);
	}

	async #stream(exchange: Exchange, allow: Allow): Promise<TurnStream> {
		const { response } = exchange;
		if (response.status !== 200) throw await this.#refused(exchange);
		const type = response.headers.get("content-type") ?? "";
		if (!type.toLowerCase().startsWith("application/x-ndjson")) {
			exchange.close();
			throw new BrainContractError("unexpected_content_type");
		}
		const values = readNdjson(bodyOf(response), this.#limits);
		let index = 0;
		const stream: TurnStream = {
			[Symbol.asyncIterator]: () => stream,
			async next() {
				try {
					const step = await values.next();
					if (step.done === true) {
						exchange.close();
						return { done: true, value: undefined };
					}
					const event = parseEvent(step.value);
					const refused = allow(event.type, index++);
					if (refused !== undefined)
						throw new BrainContractError(refused, event.type);
					return { done: false, value: event };
				} catch (error) {
					throw exchange.fail(error);
				}
			},
			// Given up before its end (the call is being abandoned): the connection is released at once.
			async return() {
				exchange.close();
				// Not awaited: a read still pending settles on its own once the connection is gone.
				void values.return(undefined).catch(() => undefined);
				return { done: true, value: undefined };
			},
		};
		return stream;
	}
}
