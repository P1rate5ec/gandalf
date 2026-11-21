import {
	BrainContractError,
	BrainRefusedError,
	BrainTransportError,
} from "./errors.js";
import { parseStrictJson } from "./strict_json.js";
import type { FetchLike, Timer } from "./transport.js";

/**
 * One HTTP request and its answer, with the two bounds every request has: one deadline, from
 * sending it to reading its last byte, kept by the injected timer; and the caller's own abort
 * signal. Whatever goes wrong, `fail` names it as one of the three typed errors (errors.ts) and
 * never carries the underlying message.
 */
export interface Exchange {
	readonly response: Response;
	/** Ends the exchange and gives the typed error for whatever went wrong. */
	fail(error: unknown): Error;
	/** Clears the deadline and releases the connection. Safe to call twice. */
	close(): void;
}

export interface ExchangeRequest {
	readonly method: "GET" | "POST";
	readonly url: string;
	readonly headers: Record<string, string>;
	readonly body?: string;
	readonly signal?: AbortSignal | undefined;
}

export async function openExchange(
	deps: { fetch: FetchLike; timer: Timer; timeout_ms: number },
	request: ExchangeRequest,
): Promise<Exchange> {
	const controller = new AbortController();
	const outer = request.signal;
	let timedOut = false;
	let closed = false;
	const onAbort = (): void => controller.abort();
	const deadline = deps.timer.set(deps.timeout_ms, () => {
		timedOut = true;
		controller.abort();
	});
	outer?.addEventListener("abort", onAbort, { once: true });
	const close = (): void => {
		if (closed) return;
		closed = true;
		deps.timer.clear(deadline);
		outer?.removeEventListener("abort", onAbort);
		controller.abort();
	};
	const fail = (error: unknown): Error => {
		close();
		if (
			error instanceof BrainContractError ||
			error instanceof BrainRefusedError ||
			error instanceof BrainTransportError
		)
			return error;
		if (timedOut) return new BrainTransportError("timeout");
		if (outer?.aborted === true) return new BrainTransportError("aborted");
		return new BrainTransportError(
			"network",
			error instanceof Error ? error.name : typeof error,
		);
	};
	if (outer?.aborted === true) throw fail(undefined);
	try {
		const response = await deps.fetch(request.url, {
			method: request.method,
			headers: request.headers,
			...(request.body === undefined ? {} : { body: request.body }),
			signal: controller.signal,
		});
		return { response, fail, close };
	} catch (error) {
		throw fail(error);
	}
}

export async function* bodyOf(response: Response): AsyncGenerator<Uint8Array> {
	if (response.body === null) return;
	yield* response.body as unknown as AsyncIterable<Uint8Array>;
}

/** Reads the whole body, bounded, and closes the exchange: its JSON, or undefined when it is not strict JSON. */
export async function readJsonBody(
	exchange: Exchange,
	max_bytes: number,
): Promise<unknown> {
	const parts: Uint8Array[] = [];
	let total = 0;
	try {
		for await (const chunk of bodyOf(exchange.response)) {
			total += chunk.length;
			if (total > max_bytes)
				throw new BrainContractError(
					"response_too_large",
					`over ${max_bytes} bytes`,
				);
			parts.push(chunk);
		}
	} catch (error) {
		throw exchange.fail(error);
	}
	exchange.close();
	try {
		// Read as strictly as a stream's line: invalid UTF-8, a byte-order mark or a key named
		// twice is "not JSON" here, so it can never pass for a documented body.
		return parseStrictJson(Buffer.concat(parts));
	} catch {
		return undefined;
	}
}
