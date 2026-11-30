// FROZEN (security review of the owner phone server, MINOR-1; RED written by the test author).
// Implementers may not edit this file. Behind `tailscale serve` every caller is 127.0.0.1, so five
// bad Bearers a minute from any tailnet peer or local process must not keep the paired phone out,
// least of all its Stop. Only failures are counted and held: a valid Bearer is let in on every
// route, before and after the limit; a further bad Bearer (or a bad pairing code) from that address
// is still 429 within the minute. The agent, the voice and the device store are fakes.
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { buildPhoneApp } from "../../../src/owner/phone/app.js";

const HOST = "nick-mac.example.ts.net";
/** Fixture secrets: never a device secret of a running instance. */
const SECRET = "fixture-device-secret-".padEnd(43, "A");
const WRONG = "fixture-wrong-secret".padEnd(43, "C");
const START = Date.parse("2030-01-07T15:00:00.000Z");
const TASK = "00000000-0000-4000-8000-0000000000f1";
const LOCAL = "127.0.0.1";

let now = START;
let stopped: string[] = [];
let ended = 0;
let submitted: string[] = [];
let app: FastifyInstance;

function deps() {
	const surface = {
		off_reason: undefined,
		drivers: [],
		submit: async (text: string) => {
			submitted.push(text);
			return { ok: true as const, task_id: TASK };
		},
		stop: async (id: string) => {
			stopped.push(id);
			return true;
		},
		endControl: () => {
			ended++;
		},
		control: async () => [],
		tasks: async () => [{ id: TASK, state: "running" }],
		task: async () => undefined,
		approvals: async () => [],
		questions: async () => [],
		decide: async () => ({ ok: true as const }),
		answer: async () => ({ ok: true as const }),
		events: async () => [],
		last_event_id: async () => 0,
		voice: {
			next: async () => undefined,
			spoken: () => false,
			heard: async () => "stale" as const,
		},
		close: async () => undefined,
	};
	return {
		deviceBySecret: async (secret: string) =>
			secret === SECRET
				? {
						id: "00000000-0000-4000-8000-0000000000d1",
						name: "Bobby's iPhone",
						key_id: "0011223344556677",
						pub: null,
					}
				: null,
		surface,
		now: () => now,
		poll_ms: 20,
		pair: async () => ({ refused: "bad_code" }),
	} as unknown as Parameters<typeof buildPhoneApp>[0];
}

beforeEach(() => {
	now = START;
	stopped = [];
	ended = 0;
	submitted = [];
	app = buildPhoneApp(deps(), { host: HOST });
});
afterEach(async () => {
	await app.close();
});

const post = (url: string, secret: string | undefined, payload?: object) =>
	app.inject({
		method: "POST",
		url,
		headers: {
			host: HOST,
			...(secret === undefined ? {} : { authorization: `Bearer ${secret}` }),
		},
		...(payload === undefined ? {} : { payload }),
		remoteAddress: LOCAL,
	});
async function lockOut(): Promise<void> {
	for (let i = 1; i <= 5; i++)
		expect((await post("/phone/say", WRONG, { text: "x" })).statusCode).toBe(
			401,
		);
	expect((await post("/phone/say", WRONG, { text: "x" })).statusCode).toBe(429);
}

describe("five bad Bearers do not keep the paired phone out", () => {
	test("Stop with the valid Bearer is accepted after the limit: Mac control ends and the live task is stopped", async () => {
		await lockOut();
		const res = await post("/phone/stop", SECRET);
		expect(res.statusCode).toBe(200);
		expect(res.json()).toEqual({ stopped: true });
		expect(ended).toBe(1);
		expect(stopped).toEqual([TASK]);
	});

	test("every Bearer route takes the valid Bearer after the limit", async () => {
		await lockOut();
		expect((await post("/phone/say", SECRET, { text: "hi" })).statusCode).toBe(
			200,
		);
		expect(submitted).toEqual(["hi"]);
		const unknown = await post("/phone/nothing-here", SECRET);
		expect(unknown.statusCode).toBe(404);
		expect(unknown.json()).toEqual({ code: "not_found" });
	});

	test("a further bad Bearer is still 429, and so is no Bearer at all, before and after a valid one", async () => {
		await lockOut();
		expect((await post("/phone/stop", WRONG)).statusCode).toBe(429);
		expect((await post("/phone/stop", undefined)).statusCode).toBe(429);
		expect((await post("/phone/stop", SECRET)).statusCode).toBe(200);
		expect((await post("/phone/stop", WRONG)).statusCode).toBe(429);
		expect(stopped).toEqual([TASK]);
	});

	test("a valid Bearer does not reset the count: the hold still ends only a minute after the failures", async () => {
		await lockOut();
		expect((await post("/phone/stop", SECRET)).statusCode).toBe(200);
		now += 30_000;
		expect((await post("/phone/stop", WRONG)).statusCode).toBe(429);
		now += 31_000;
		expect((await post("/phone/stop", WRONG)).statusCode).toBe(401);
	});

	test("pairing stays rate limited after five failures: a further code is 429 (control)", async () => {
		await lockOut();
		const res = await post("/phone/pair", undefined, {
			code: "fixture-pair-code-AAAAAAAAAA",
			device_name: "x",
			key_id: "0011223344556677",
			pub: "AAAA",
		});
		expect(res.statusCode).toBe(429);
	});

	test("successes are never counted: many valid requests, then one bad Bearer, is 401 (control)", async () => {
		for (let i = 0; i < 10; i++)
			expect((await post("/phone/stop", SECRET)).statusCode).toBe(200);
		expect((await post("/phone/stop", WRONG)).statusCode).toBe(401);
	});
});
