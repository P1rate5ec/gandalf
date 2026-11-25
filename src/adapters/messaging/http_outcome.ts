import { err, type Result } from "../../domain/shared/result.js";
import type { DeliveryMessage, DeliverySendError } from "./port.js";

/** What every fetch-based sender shares: one bounded request and an answer told by kind. */

export type SendResult = Result<
	{ provider_message_id: string },
	DeliverySendError
>;
export type Sent = { readonly status: number; readonly body: unknown };

const MAX_ANSWER = 256 * 1024;

export const failed = (
	code: DeliverySendError["code"],
	message: string,
): SendResult => err({ code, message });

/** Errors raised before any byte of a request could have reached the provider. */
const BEFORE_SENDING = new Set([
	"ECONNREFUSED",
	"ENOTFOUND",
	"EAI_AGAIN",
	"EHOSTUNREACH",
	"ENETUNREACH",
	"UND_ERR_CONNECT_TIMEOUT",
]);

function neverLeft(error: unknown): boolean {
	const cause = (error as { cause?: { code?: unknown; errors?: unknown[] } })
		?.cause;
	const codes = [
		cause?.code,
		...(cause?.errors ?? []).map((e) => (e as { code?: unknown })?.code),
	].filter((code) => code !== undefined);
	return (
		codes.length > 0 && codes.every((code) => BEFORE_SENDING.has(String(code)))
	);
}

async function bounded(response: Response): Promise<unknown> {
	const text = await response.text();
	if (text.length > MAX_ANSWER) return undefined;
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

/** One request, never redirected, over within `timeout_ms`, answer included. */
export async function sendOnce(
	request: typeof fetch,
	url: string,
	init: { headers: Record<string, string>; body: string },
	timeout_ms: number,
): Promise<Sent | DeliverySendError> {
	let response: Response;
	try {
		response = await request(url, {
			method: "POST",
			...init,
			redirect: "error",
			signal: AbortSignal.timeout(timeout_ms),
		});
	} catch (error) {
		return neverLeft(error)
			? { code: "unavailable", message: "the provider could not be reached" }
			: { code: "unknown", message: "the provider did not answer" };
	}
	try {
		return { status: response.status, body: await bounded(response) };
	} catch {
		// The status arrived and its body did not.
		return response.status >= 400 && response.status < 500
			? { status: response.status, body: undefined }
			: { code: "unknown", message: "the provider's answer was cut off" };
	}
}

/** A status that is not success, by kind. */
export function refusedStatus(status: number, code: string): SendResult {
	const named = `status ${status}${code === "" ? "" : `, code ${code}`}`;
	if (status === 429)
		return failed("unavailable", `the provider is busy (${named})`);
	if (status === 401 || status === 403)
		return failed("not_configured", `the provider refused the key (${named})`);
	if (status >= 400 && status < 500)
		return failed("rejected", `the provider refused it (${named})`);
	return failed("unknown", `the provider failed (${named})`);
}

/** A provider's own short error code, or "" when it is not one that is safe to keep. */
export const shortCode = (value: unknown): string =>
	(typeof value === "number" || typeof value === "string") &&
	/^[A-Za-z0-9_]{1,60}$/.test(String(value))
		? String(value)
		: "";

export const field = (body: unknown, name: string): unknown =>
	typeof body === "object" && body !== null
		? (body as Record<string, unknown>)[name]
		: undefined;

const MAX_REMEMBERED = 10_000;

/**
 * The same key is one send in this process, whoever asks and when. What certainly was not sent
 * is forgotten, so it can be tried again. The same key with another message is refused.
 */
export class SentKeys {
	private readonly known = new Map<
		string,
		{ readonly what: string; readonly result: Promise<SendResult> }
	>();

	once(
		message: DeliveryMessage,
		send: () => Promise<SendResult>,
	): Promise<SendResult> {
		const key = message.idempotency_key;
		const what = JSON.stringify([
			message.channel,
			message.to,
			message.subject,
			message.body,
		]);
		const before = this.known.get(key);
		if (before !== undefined)
			return before.what === what
				? before.result
				: Promise.resolve(
						failed("rejected", "the key was used for another message"),
					);
		const result = send().then((outcome) => {
			if (
				!outcome.ok &&
				["unavailable", "not_configured"].includes(outcome.error.code)
			)
				this.known.delete(key);
			return outcome;
		});
		this.known.set(key, { what, result });
		if (this.known.size > MAX_REMEMBERED) {
			const oldest = this.known.keys().next();
			if (oldest.done !== true) this.known.delete(oldest.value);
		}
		return result;
	}
}
