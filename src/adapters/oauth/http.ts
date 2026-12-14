/*
 * One bounded HTTPS request for the connections' adapters: a timeout, at most 2 MB of answer, the
 * answer read as JSON when it is JSON. No header, body or answer is ever logged or put in an error.
 */

export type FetchImpl = typeof fetch;

export type Answer =
	| { readonly ok: true; readonly status: number; readonly json: unknown }
	| { readonly ok: false; readonly code: "unreachable" | "bad_answer" };

const MAX_ANSWER = 2 * 1024 * 1024;

export async function request(
	fetchImpl: FetchImpl,
	url: string,
	init: {
		method: "GET" | "POST" | "PUT";
		headers?: Record<string, string>;
		body?: string;
	},
	timeout_ms = 20_000,
): Promise<Answer> {
	let res: Response;
	try {
		res = await fetchImpl(url, {
			method: init.method,
			headers: { accept: "application/json", ...(init.headers ?? {}) },
			...(init.body === undefined ? {} : { body: init.body }),
			redirect: "error",
			signal: AbortSignal.timeout(timeout_ms),
		});
	} catch {
		return { ok: false, code: "unreachable" };
	}
	const read = await readCapped(res, MAX_ANSWER);
	if (!read.ok) return read;
	const text = read.text;
	if (text.trim() === "") return { ok: true, status: res.status, json: null };
	try {
		return { ok: true, status: res.status, json: JSON.parse(text) as unknown };
	} catch {
		// A non-JSON error page: the status still says what happened.
		return res.ok
			? { ok: false, code: "bad_answer" }
			: { ok: true, status: res.status, json: null };
	}
}

/**
 * The body as text, at most `max` bytes (review F-9, D-161): a declared length over it is refused
 * before reading, and a stream is cancelled as soon as it passes it, so a huge answer is never held.
 */
async function readCapped(
	res: Response,
	max: number,
): Promise<
	{ ok: true; text: string } | { ok: false; code: "unreachable" | "bad_answer" }
> {
	const declared = Number(res.headers.get("content-length") ?? "");
	if (Number.isFinite(declared) && declared > max) {
		await res.body?.cancel().catch(() => undefined);
		return { ok: false, code: "bad_answer" };
	}
	if (res.body === null) return { ok: true, text: "" };
	const reader = res.body.getReader();
	const parts: Uint8Array[] = [];
	let size = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > max) {
				await reader.cancel().catch(() => undefined);
				return { ok: false, code: "bad_answer" };
			}
			parts.push(value);
		}
	} catch {
		return { ok: false, code: "unreachable" };
	}
	return { ok: true, text: Buffer.concat(parts).toString("utf8") };
}

export const form = (fields: Record<string, string>): string =>
	new URLSearchParams(fields).toString();

/** The kind of a failed API answer, from its status alone. */
export function failureOf(
	status: number,
): "unauthorized" | "forbidden" | "not_found" | "rate_limited" | "bad_answer" {
	if (status === 401) return "unauthorized";
	if (status === 403) return "forbidden";
	if (status === 404) return "not_found";
	if (status === 429) return "rate_limited";
	return "bad_answer";
}

export const field = (value: unknown, name: string): unknown =>
	typeof value === "object" && value !== null
		? (value as Record<string, unknown>)[name]
		: undefined;

export const text = (value: unknown, name: string): string | null => {
	const got = field(value, name);
	return typeof got === "string" ? got : null;
};
