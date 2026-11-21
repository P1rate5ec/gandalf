// The transport client against a fake fetch: what it sends, how it bounds time and size, and
// that no failure ever carries the bearer token. The real brain is driven in
// tests/integration/voice_loop/.
import { describe, expect, test } from "vitest";
import {
	BrainClient,
	type FetchLike,
	type Timer,
} from "../../../src/voice_loop/brain_client.js";
import {
	BrainContractError,
	BrainRefusedError,
	BrainTransportError,
} from "../../../src/voice_loop/errors.js";

const TOKEN = "unit-test-token-never-printed-0123";
const ID = "00000000-0000-4000-8000-000000000001";
const NDJSON = { "content-type": "application/x-ndjson; charset=utf-8" };
const JSON_TYPE = { "content-type": "application/json; charset=utf-8" };

/** A timer the test fires by hand: no wall clock anywhere. */
class ManualTimer implements Timer {
	readonly pending = new Map<number, { ms: number; run: () => void }>();
	private next = 1;
	set(ms: number, run: () => void): unknown {
		this.pending.set(this.next, { ms, run });
		return this.next++;
	}
	clear(handle: unknown): void {
		this.pending.delete(handle as number);
	}
	fire(): void {
		for (const [handle, { run }] of [...this.pending]) {
			this.pending.delete(handle);
			run();
		}
	}
}

interface Seen {
	url: string;
	method: string;
	headers: Record<string, string>;
	body: unknown;
	signal: AbortSignal;
}

function fakeFetch(answer: (seen: Seen) => Response | Promise<Response>) {
	const calls: Seen[] = [];
	const fetch: FetchLike = async (url, init) => {
		const seen: Seen = {
			url,
			method: init.method,
			headers: { ...init.headers },
			body: init.body === undefined ? undefined : JSON.parse(init.body),
			signal: init.signal,
		};
		calls.push(seen);
		return answer(seen);
	};
	return { fetch, calls };
}

const client = (
	fetch: FetchLike,
	timer: Timer = new ManualTimer(),
	extra = {},
) =>
	new BrainClient({
		base_url: "http://127.0.0.1:4300",
		token: TOKEN,
		fetch,
		timer,
		...extra,
	});

const lines = (...values: unknown[]): string =>
	values.map((v) => `${JSON.stringify(v)}\n`).join("");
const drain = async <T>(events: AsyncIterable<T>): Promise<T[]> => {
	const out: T[] = [];
	for await (const e of events) out.push(e);
	return out;
};
/** A fetch that never answers until its signal aborts, as a stalled server looks. */
const stalled: FetchLike = (_url, init) =>
	new Promise((_resolve, reject) => {
		init.signal.addEventListener("abort", () =>
			reject(new DOMException("This operation was aborted", "AbortError")),
		);
	});

describe("what the client sends", () => {
	test("each route: method, path, bearer header and JSON body", async () => {
		const say = { type: "say", turn_id: "turn-1", text: "Hello." };
		const { fetch, calls } = fakeFetch((seen) => {
			if (seen.url.endsWith("/v1/calls"))
				return new Response(lines({ type: "call", call_id: ID }, say), {
					headers: NDJSON,
				});
			if (seen.url.endsWith("/spoken"))
				return new Response(null, { status: 204 });
			if (seen.url.endsWith("/end"))
				return new Response(
					JSON.stringify({
						call_id: ID,
						end_reason: "caller_hangup",
						contact_id: null,
						lead_ids: [],
						appointment_ids: [],
						task_ids: [],
						product_request_ids: [],
						is_urgent: false,
						turn_count: 1,
						metrics: [],
					}),
					{ headers: JSON_TYPE },
				);
			if (seen.url.endsWith("/healthz"))
				return new Response('{"status":"ok"}', { headers: JSON_TYPE });
			if (seen.url.endsWith("/readyz"))
				return new Response(
					'{"status":"unavailable","database":"ok","llm_configured":false}',
					{ status: 503, headers: JSON_TYPE },
				);
			return new Response(lines(say), { headers: NDJSON });
		});
		const c = client(fetch);
		const started = await c.startCall({
			provider: "robot",
			provider_call_id: "p-1",
			from_e164: null,
		});
		expect(started.call_id).toBe(ID);
		expect(started.resumed).toBe(false);
		expect(await drain(started.events)).toEqual([say]);
		const report = {
			turn_id: "turn-1",
			text: "Hello.",
			was_interrupted: false,
		};
		expect(
			await drain(
				await c.input(
					ID,
					{ kind: "speech", text: "Hi", confidence: 0.9 },
					{ spoken: report },
				),
			),
		).toEqual([say]);
		await c.input(ID, { kind: "dtmf", digits: "1#" });
		await c.input(ID, { kind: "silence" });
		await c.spoken(ID, report);
		await c.transferResult(ID, "failed");
		expect((await c.end(ID, "caller_hangup")).end_reason).toBe("caller_hangup");
		await c.healthz();
		expect(await c.readyz()).toEqual({
			status: "unavailable",
			database: "ok",
			llm_configured: false,
		});

		expect(
			calls.map(
				(s) => `${s.method} ${s.url.replace("http://127.0.0.1:4300", "")}`,
			),
		).toEqual([
			"POST /v1/calls",
			`POST /v1/calls/${ID}/input`,
			`POST /v1/calls/${ID}/input`,
			`POST /v1/calls/${ID}/input`,
			`POST /v1/calls/${ID}/spoken`,
			`POST /v1/calls/${ID}/transfer-result`,
			`POST /v1/calls/${ID}/end`,
			"GET /healthz",
			"GET /readyz",
		]);
		expect(calls.map((s) => s.body)).toEqual([
			{ provider: "robot", provider_call_id: "p-1", from_e164: null },
			{ kind: "speech", text: "Hi", confidence: 0.9, spoken: report },
			{ kind: "dtmf", digits: "1#" },
			{ kind: "silence" },
			report,
			{ result: "failed" },
			{ reason: "caller_hangup" },
			undefined,
			undefined,
		]);
		for (const seen of calls.slice(0, 7)) {
			expect(seen.headers.authorization).toBe(`Bearer ${TOKEN}`);
			expect(seen.headers["content-type"]).toBe("application/json");
		}
		// /healthz is public: the token is not sent where it is not needed.
		expect(calls[7]?.headers.authorization).toBeUndefined();
		expect(calls[8]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
	});

	test("the token is never in the URL, and a call id cannot change the path", async () => {
		const { fetch, calls } = fakeFetch(
			() => new Response(null, { status: 204 }),
		);
		await client(fetch).spoken("../../admin?x=1", {
			turn_id: "t",
			text: "",
			was_interrupted: false,
		});
		expect(calls[0]?.url).toBe(
			"http://127.0.0.1:4300/v1/calls/..%2F..%2Fadmin%3Fx%3D1/spoken",
		);
		expect(calls[0]?.url).not.toContain(TOKEN);
	});

	test("a base URL with a path, query or credentials, or an empty token, is refused at construction", () => {
		const { fetch } = fakeFetch(() => new Response(null));
		for (const base_url of [
			"http://127.0.0.1:1/x",
			"http://u:p@127.0.0.1:1",
			"http://127.0.0.1:1/?a=1",
			"ftp://127.0.0.1",
			"nonsense",
		])
			expect(() => new BrainClient({ base_url, token: TOKEN, fetch })).toThrow(
				TypeError,
			);
		expect(
			() =>
				new BrainClient({ base_url: "http://127.0.0.1:1", token: " ", fetch }),
		).toThrow(TypeError);
	});
});

describe("time bounds, from an injected timer", () => {
	test("a request that gets no answer fails with timeout when the timer fires, and its signal is aborted", async () => {
		const timer = new ManualTimer();
		let signal: AbortSignal | undefined;
		const c = client(
			(url, init) => {
				signal = init.signal;
				return stalled(url, init);
			},
			timer,
			{ request_timeout_ms: 1234 },
		);
		const pending = c.spoken(ID, {
			turn_id: "t",
			text: "",
			was_interrupted: false,
		});
		const outcome = pending.catch((e: unknown) => e);
		expect([...timer.pending.values()].map((p) => p.ms)).toEqual([1234]);
		timer.fire();
		const error = await outcome;
		expect(error).toBeInstanceOf(BrainTransportError);
		expect((error as BrainTransportError).kind).toBe("timeout");
		expect(signal?.aborted).toBe(true);
	});

	test("a stream that stalls after its first line fails with timeout while being read", async () => {
		const timer = new ManualTimer();
		const encoder = new TextEncoder();
		const c = client(async (_url, init) => {
			const body = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(
						encoder.encode(
							lines({ type: "say", turn_id: "turn-2", text: "One moment." }),
						),
					);
					init.signal.addEventListener("abort", () =>
						controller.error(new DOMException("aborted", "AbortError")),
					);
				},
			});
			return new Response(body, { headers: NDJSON });
		}, timer);
		const events = (await c.input(ID, { kind: "silence" }))[
			Symbol.asyncIterator
		]();
		expect((await events.next()).value).toEqual({
			type: "say",
			turn_id: "turn-2",
			text: "One moment.",
		});
		const second = events.next().catch((e: unknown) => e);
		timer.fire();
		expect(await second).toMatchObject({
			name: "BrainTransportError",
			kind: "timeout",
		});
		expect(timer.pending.size).toBe(0);
	});

	test("the caller's own signal aborts with aborted, not timeout", async () => {
		const abort = new AbortController();
		const pending = client(stalled)
			.end(ID, "caller_hangup", { signal: abort.signal })
			.catch((e: unknown) => e);
		abort.abort();
		expect(await pending).toMatchObject({
			name: "BrainTransportError",
			kind: "aborted",
		});
		const already = await client(stalled)
			.healthz({ signal: AbortSignal.abort() })
			.catch((e: unknown) => e);
		expect(already).toMatchObject({ kind: "aborted" });
	});

	test("the timer is cleared when a request finishes, and when a stream is abandoned", async () => {
		const timer = new ManualTimer();
		const say = { type: "say", turn_id: "turn-1", text: "Hello." };
		let aborted = false;
		const { fetch } = fakeFetch((seen) => {
			seen.signal.addEventListener("abort", () => {
				aborted = true;
			});
			return seen.url.endsWith("/spoken")
				? new Response(null, { status: 204 })
				: new Response(lines(say, say, say), { headers: NDJSON });
		});
		const c = client(fetch, timer);
		await c.spoken(ID, { turn_id: "t", text: "", was_interrupted: false });
		expect(timer.pending.size).toBe(0);
		for await (const _event of await c.input(ID, { kind: "silence" })) break;
		expect(timer.pending.size).toBe(0);
		// Abandoning a stream releases the connection: a hung-up call must not hold a socket.
		expect(aborted).toBe(true);
	});

	test("a failed connection is network, and names the error's class only", async () => {
		const error = await client(async () => {
			throw new TypeError(
				`fetch failed for http://127.0.0.1:4300 with ${TOKEN}`,
			);
		})
			.healthz()
			.catch((e: unknown) => e);
		expect(error).toMatchObject({
			name: "BrainTransportError",
			kind: "network",
			cause_class: "TypeError",
		});
		expect(String((error as Error).message)).not.toContain(TOKEN);
		expect(JSON.stringify(error)).not.toContain(TOKEN);
	});
});

describe("size bounds and answers outside the contract", () => {
	const answering = (response: () => Response) =>
		client(fakeFetch(response).fetch);

	test("a JSON body over the bound is response_too_large", async () => {
		const big = JSON.stringify({ code: "x".repeat(70_000) });
		const c = client(
			fakeFetch(() => new Response(big, { headers: JSON_TYPE })).fetch,
			new ManualTimer(),
			{ limits: { max_line_bytes: 1000, max_response_bytes: 65_536 } },
		);
		await expect(c.end(ID, "caller_hangup")).rejects.toMatchObject({
			name: "BrainContractError",
			reason: "response_too_large",
		});
	});

	test("a stream line over the bound is line_too_long", async () => {
		const c = client(
			fakeFetch(
				() =>
					new Response(
						lines({ type: "say", turn_id: "t", text: "x".repeat(500) }),
						{ headers: NDJSON },
					),
			).fetch,
			new ManualTimer(),
			{ limits: { max_line_bytes: 100, max_response_bytes: 10_000 } },
		);
		await expect(
			drain(await c.input(ID, { kind: "silence" })),
		).rejects.toMatchObject({ reason: "line_too_long" });
	});

	test("a 200 that is not NDJSON, where a stream is documented, is unexpected_content_type", async () => {
		await expect(
			answering(
				() =>
					new Response("<html>proxy</html>", {
						headers: { "content-type": "text/html" },
					}),
			).input(ID, { kind: "silence" }),
		).rejects.toMatchObject({ reason: "unexpected_content_type" });
	});

	test("the first line of a started call must be the call line", async () => {
		await expect(
			answering(
				() =>
					new Response(lines({ type: "say", turn_id: "t", text: "Hi" }), {
						headers: NDJSON,
					}),
			).startCall({ provider: "p", provider_call_id: "c" }),
		).rejects.toMatchObject({ reason: "missing_call_line" });
		await expect(
			answering(() => new Response("", { headers: NDJSON })).startCall({
				provider: "p",
				provider_call_id: "c",
			}),
		).rejects.toMatchObject({ reason: "missing_call_line" });
	});

	test("a documented line on a route that never sends it is unexpected_event", async () => {
		const c = answering(
			() =>
				new Response(lines({ type: "call", call_id: ID }), { headers: NDJSON }),
		);
		await expect(
			drain(await c.input(ID, { kind: "silence" })),
		).rejects.toMatchObject({ reason: "unexpected_event" });
		const t = answering(
			() =>
				new Response(lines({ type: "spoken_report_refused", code: "error" }), {
					headers: NDJSON,
				}),
		);
		await expect(
			drain(await t.transferResult(ID, "failed")),
		).rejects.toMatchObject({ reason: "unexpected_event" });
	});

	test("an unknown line fails the stream after the lines before it", async () => {
		const c = answering(
			() =>
				new Response(
					lines({ type: "say", turn_id: "t", text: "Hi" }, { type: "whisper" }),
					{ headers: NDJSON },
				),
		);
		const seen: unknown[] = [];
		const read = async () => {
			for await (const e of await c.input(ID, { kind: "silence" }))
				seen.push(e);
		};
		await expect(read()).rejects.toMatchObject({ reason: "unknown_event" });
		expect(seen).toHaveLength(1);
	});

	test("a status and code the contract does not hold is unexpected_status; a body that is not JSON too", async () => {
		const a = await answering(
			() =>
				new Response('{"code":"teapot"}', { status: 418, headers: JSON_TYPE }),
		)
			.spoken(ID, { turn_id: "t", text: "", was_interrupted: false })
			.catch((e: unknown) => e);
		expect(a).toBeInstanceOf(BrainContractError);
		expect(a).toMatchObject({
			reason: "unexpected_status",
			detail: "418 teapot",
		});
		const b = await answering(
			() => new Response("Bad Gateway", { status: 502 }),
		)
			.end(ID, "caller_hangup")
			.catch((e: unknown) => e);
		expect(b).toMatchObject({ reason: "unexpected_status", detail: "502" });
		// A 200 where 204 is documented is not silently taken as success.
		const c = await answering(
			() => new Response("{}", { status: 200, headers: JSON_TYPE }),
		)
			.spoken(ID, { turn_id: "t", text: "", was_interrupted: false })
			.catch((e: unknown) => e);
		expect(c).toMatchObject({ reason: "unexpected_status" });
	});

	test("a code is never echoed unless it is a short plain word", async () => {
		const error = await answering(
			() =>
				new Response(JSON.stringify({ code: "caller said 416 555 0123" }), {
					status: 400,
					headers: JSON_TYPE,
				}),
		)
			.end(ID, "caller_hangup")
			.catch((e: unknown) => e);
		expect(error).toMatchObject({ reason: "unexpected_status", detail: "400" });
	});

	test("a documented refusal is a BrainRefusedError with its kind, status, code and retry-after", async () => {
		const error = await answering(
			() =>
				new Response('{"code":"rate_limited"}', {
					status: 429,
					headers: { ...JSON_TYPE, "retry-after": "300" },
				}),
		)
			.readyz()
			.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(BrainRefusedError);
		expect(error).toMatchObject({
			kind: "rate_limited",
			status: 429,
			code: "rate_limited",
			retry_after_s: 300,
		});
	});
});
