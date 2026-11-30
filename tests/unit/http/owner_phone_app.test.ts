// FROZEN (plan 2026-11-30 owner phone app, Task 5; RED written by the test author). Implementers
// may not edit this file. The phone server (`owner:phone`, src/owner/phone/app.ts): exact Host,
// device Bearer, five failures a minute per address, a removed phone is out at once, a broken
// utterance never reaches the agent, and a typed turn gives `status thinking`, then `reply`, then
// its speech as a WAV. The agent, the voice and the device store are fakes; nothing is real.
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { buildPhoneApp } from "../../../src/owner/phone/app.js";

const HOST = "nick-mac.example.ts.net";
/** Fixture secrets: never a device secret of a running instance. */
const SECRET = "fixture-device-secret-".padEnd(43, "A");
const START = Date.parse("2030-01-07T15:00:00.000Z");
const TASK = "00000000-0000-4000-8000-0000000000f1";

/** A whole 16 kHz mono 16-bit PCM WAV of `bytes` bytes of silence. */
function wav(bytes: number): Buffer {
	const head = Buffer.alloc(44);
	head.write("RIFF", 0, "ascii");
	head.writeUInt32LE(36 + bytes, 4);
	head.write("WAVE", 8, "ascii");
	head.write("fmt ", 12, "ascii");
	head.writeUInt32LE(16, 16);
	head.writeUInt16LE(1, 20);
	head.writeUInt16LE(1, 22);
	head.writeUInt32LE(16_000, 24);
	head.writeUInt32LE(32_000, 28);
	head.writeUInt16LE(2, 32);
	head.writeUInt16LE(16, 34);
	head.write("data", 36, "ascii");
	head.writeUInt32LE(bytes, 40);
	return Buffer.concat([head, Buffer.alloc(bytes)]);
}

interface EventRow {
	id: number;
	task_id: string | null;
	kind: string;
	ref_id: string | null;
	speak: string;
}

let now = START;
let removed = false;
let rows: EventRow[] = [];
let submitted: string[] = [];
let heard: number = 0;
let said: string[] = [];
const SPEECH = wav(3200);

function deps() {
	const surface = {
		off_reason: undefined,
		drivers: [],
		submit: async (text: string) => {
			submitted.push(text);
			return { ok: true as const, task_id: TASK };
		},
		stop: async () => true,
		endControl: () => undefined,
		control: async () => [],
		tasks: async () => [],
		task: async () => undefined,
		approvals: async () => [],
		questions: async () => [],
		decide: async () => ({ ok: true as const }),
		answer: async () => ({ ok: true as const }),
		events: async (after: number) => rows.filter((r) => r.id > after),
		last_event_id: async () => rows.at(-1)?.id ?? 0,
		voice: {
			next: async () => undefined,
			spoken: () => false,
			heard: async () => "stale" as const,
		},
		close: async () => undefined,
	};
	// The fields this test relies on (the implementation may add more, unused here):
	// deviceBySecret (Task 4's lookup, bound to the database), surface, voice, now (ms), poll_ms.
	return {
		deviceBySecret: async (secret: string) =>
			secret === SECRET && !removed
				? {
						id: "00000000-0000-4000-8000-0000000000d1",
						name: "Bobby's iPhone",
						key_id: "0011223344556677",
						pub: null,
						created_at: new Date(START),
						removed_at: null,
					}
				: null,
		surface,
		voice: {
			synthesize: async ({ text }: { text: string }) => {
				said.push(text);
				return new Uint8Array(SPEECH);
			},
			transcribe: async () => {
				heard++;
				return "what is on today";
			},
		},
		now: () => now,
		poll_ms: 20,
	} as unknown as Parameters<typeof buildPhoneApp>[0];
}

let app: FastifyInstance | undefined;
beforeEach(() => {
	now = START;
	removed = false;
	rows = [];
	submitted = [];
	heard = 0;
	said = [];
	app = buildPhoneApp(deps(), { host: HOST });
});
afterEach(async () => {
	await app?.close();
	app = undefined;
});

const bearer = (secret = SECRET) => ({ authorization: `Bearer ${secret}` });
const say = (
	headers: Record<string, string>,
	remoteAddress = "100.64.0.1",
	text = "what is on today",
) =>
	(app as FastifyInstance).inject({
		method: "POST",
		url: "/phone/say",
		headers: { host: HOST, ...headers },
		payload: { text },
		remoteAddress,
	});

describe("who may talk to it", () => {
	test("a wrong Host is 421, even with the right secret; nothing reaches the agent", async () => {
		for (const host of [
			"evil.example",
			`${HOST}.evil.example`,
			`${HOST}:443`,
			"127.0.0.1",
			HOST.toUpperCase(),
		]) {
			const res = await (app as FastifyInstance).inject({
				method: "POST",
				url: "/phone/say",
				headers: { host, ...bearer() },
				payload: { text: "hi" },
			});
			expect(res.statusCode, host).toBe(421);
			expect(res.json()).toEqual({ code: "wrong_host" });
		}
		expect(submitted).toEqual([]);
	});

	test("no Bearer, or the wrong one, is 401 and nothing reaches the agent", async () => {
		expect((await say({}, "100.64.0.2")).statusCode).toBe(401);
		expect(
			(await say(bearer("fixture-other-secret".padEnd(43, "B")), "100.64.0.3"))
				.statusCode,
		).toBe(401);
		expect(submitted).toEqual([]);
		expect((await say(bearer(), "100.64.0.4")).statusCode).toBe(200);
		expect(submitted).toEqual(["what is on today"]);
	});

	// Amended by the test author in the security-review fix round (MINOR-1): it pinned "then even the
	// right secret waits", which let any local process keep the paired phone's Stop at 429. Only
	// failures are held now; the right secret is let in. See owner_phone_lockout.test.ts.
	test("the sixth failure in a minute from one address is 429, and the right secret is still let in; another address is not held", async () => {
		const wrong = bearer("fixture-wrong-secret".padEnd(43, "C"));
		for (let i = 1; i <= 5; i++)
			expect((await say(wrong, "100.64.0.9")).statusCode, `try ${i}`).toBe(401);
		const sixth = await say(wrong, "100.64.0.9");
		expect(sixth.statusCode).toBe(429);
		expect(sixth.json()).toEqual({ code: "rate_limited" });
		expect(submitted).toEqual([]);
		expect((await say(bearer(), "100.64.0.9")).statusCode).toBe(200);
		expect(submitted).toEqual(["what is on today"]);
		// Another address in the same minute.
		expect((await say(wrong, "100.64.0.10")).statusCode).toBe(401);
		expect((await say(bearer(), "100.64.0.10")).statusCode).toBe(200);
		// A minute later, the first address may fail again before it is held.
		now += 61_000;
		expect((await say(wrong, "100.64.0.9")).statusCode).toBe(401);
		expect((await say(bearer(), "100.64.0.9")).statusCode).toBe(200);
	});

	test("a phone removed at the Mac is 401 on its next request, with no restart", async () => {
		expect((await say(bearer(), "100.64.0.20")).statusCode).toBe(200);
		removed = true;
		const res = await say(bearer(), "100.64.0.20");
		expect(res.statusCode).toBe(401);
		expect(res.json()).toEqual({ code: "unauthorized" });
		expect(submitted).toHaveLength(1);
	});
});

describe("an utterance", () => {
	const hear = (body: Buffer) =>
		(app as FastifyInstance).inject({
			method: "POST",
			url: "/phone/hear",
			headers: { host: HOST, ...bearer(), "content-type": "audio/wav" },
			payload: body,
			remoteAddress: "100.64.0.30",
		});

	test("a whole WAV is heard and becomes one turn", async () => {
		const res = await hear(wav(16_000));
		expect(res.statusCode).toBe(200);
		expect(res.json()).toMatchObject({
			turn_id: expect.any(String),
			text: "what is on today",
		});
		expect(heard).toBe(1);
		expect(submitted).toEqual(["what is on today"]);
	});

	test("a truncated WAV is 400 `bad_audio`: nothing is transcribed and nothing reaches the agent", async () => {
		const whole = wav(16_000);
		for (const cut of [
			whole.subarray(0, 44 + 100),
			whole.subarray(0, 20),
			whole.subarray(0, whole.length - 1),
		]) {
			const res = await hear(cut);
			expect(res.statusCode).toBe(400);
			expect(res.json()).toEqual({ code: "bad_audio" });
		}
		const notWav = await hear(Buffer.from("this is not a wav file at all"));
		expect(notWav.statusCode).toBe(400);
		expect(heard).toBe(0);
		expect(submitted).toEqual([]);
	});

	test("an upload cut off by the network never reaches the agent", async () => {
		const a = app as FastifyInstance;
		await a.listen({ host: "127.0.0.1", port: 0 });
		const { port } = a.server.address() as AddressInfo;
		const whole = wav(16_000);
		await new Promise<void>((resolve) => {
			const req = httpRequest({
				host: "127.0.0.1",
				port,
				method: "POST",
				path: "/phone/hear",
				headers: {
					host: HOST,
					...bearer(),
					"content-type": "audio/wav",
					"content-length": String(whole.length),
				},
			});
			req.on("error", () => resolve());
			req.on("close", () => resolve());
			req.write(whole.subarray(0, 4_000), () => {
				setTimeout(() => req.destroy(), 50);
			});
		});
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(heard).toBe(0);
		expect(submitted).toEqual([]);
	});
});

describe("a turn on the event stream", () => {
	/**
	 * Reads the stream as named events until `want` has been seen or the time runs out. The
	 * stream answers at once (its headers, or a comment line), so the phone knows it is
	 * connected; `during` runs only then, so nothing it causes can come before the subscription.
	 */
	async function stream(
		port: number,
		want: (seen: { event: string; data: Record<string, unknown> }[]) => boolean,
		during: () => Promise<void>,
	) {
		const seen: { event: string; data: Record<string, unknown> }[] = [];
		let buffer = "";
		let close: () => void = () => undefined;
		const done = new Promise<void>((resolve, reject) => {
			const timer = setTimeout(
				() => reject(new Error(`stream timed out: ${JSON.stringify(seen)}`)),
				10_000,
			);
			const req = httpRequest(
				{
					host: "127.0.0.1",
					port,
					method: "GET",
					path: "/phone/events",
					headers: { host: HOST, ...bearer(), accept: "text/event-stream" },
				},
				(res) => {
					expect(res.statusCode).toBe(200);
					expect(String(res.headers["content-type"])).toMatch(
						/^text\/event-stream/,
					);
					res.setEncoding("utf8");
					res.on("data", (chunk: string) => {
						buffer += chunk;
						const blocks = buffer.split("\n\n");
						buffer = blocks.pop() ?? "";
						for (const block of blocks) {
							const event = /^event: (.+)$/m.exec(block)?.[1];
							const data = /^data: (.+)$/m.exec(block)?.[1];
							if (event !== undefined && data !== undefined)
								seen.push({ event, data: JSON.parse(data) });
						}
						if (want(seen)) {
							clearTimeout(timer);
							resolve();
						}
					});
					void during();
				},
			);
			req.on("error", reject);
			close = () => req.destroy();
			req.end();
		});
		try {
			await done;
		} finally {
			close();
		}
		return seen;
	}

	test("say -> `status` thinking, then `reply` with the agent's words; then the speech of the turn as a WAV", async () => {
		const a = app as FastifyInstance;
		await a.listen({ host: "127.0.0.1", port: 0 });
		const { port } = a.server.address() as AddressInfo;
		let turn_id = "";
		const seen = await stream(
			port,
			(s) => s.some((e) => e.event === "reply"),
			async () => {
				const res = await say(bearer(), "100.64.0.40");
				expect(res.statusCode).toBe(200);
				turn_id = (res.json() as { turn_id: string }).turn_id;
				expect(turn_id).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
				// The agent finishes the task the turn started.
				rows.push({
					id: 1,
					task_id: TASK,
					kind: "task_finished",
					ref_id: null,
					speak: "You have two visits today.",
				});
			},
		);
		const thinking = seen.findIndex(
			(e) => e.event === "status" && e.data.state === "thinking",
		);
		const reply = seen.findIndex((e) => e.event === "reply");
		expect(thinking).toBeGreaterThanOrEqual(0);
		expect(thinking).toBeLessThan(reply);
		expect(seen[thinking]?.data.turn_id).toBe(turn_id);
		expect(seen[reply]?.data).toEqual({
			turn_id,
			text: "You have two visits today.",
		});

		const speech = await a.inject({
			method: "GET",
			url: `/phone/speech/${turn_id}`,
			headers: { host: HOST, ...bearer() },
			remoteAddress: "100.64.0.40",
		});
		expect(speech.statusCode).toBe(200);
		expect(speech.headers["content-type"]).toMatch(/^audio\/wav/);
		expect(Buffer.from(speech.rawPayload).equals(SPEECH)).toBe(true);
		expect(said).toContain("You have two visits today.");

		// Another turn id, and the same one ten minutes later: 404.
		const other = await a.inject({
			method: "GET",
			url: "/phone/speech/no-such-turn",
			headers: { host: HOST, ...bearer() },
			remoteAddress: "100.64.0.40",
		});
		expect(other.statusCode).toBe(404);
		now += 10 * 60_000 + 1_000;
		const late = await a.inject({
			method: "GET",
			url: `/phone/speech/${turn_id}`,
			headers: { host: HOST, ...bearer() },
			remoteAddress: "100.64.0.40",
		});
		expect(late.statusCode).toBe(404);
	});

	test("the stream needs the device secret too", async () => {
		const res = await (app as FastifyInstance).inject({
			method: "GET",
			url: "/phone/events",
			headers: { host: HOST },
			remoteAddress: "100.64.0.50",
		});
		expect(res.statusCode).toBe(401);
	});
});
