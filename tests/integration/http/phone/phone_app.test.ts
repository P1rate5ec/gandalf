import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LlmEvent } from "../../../../src/adapters/llm/port.js";
import {
	ScriptedLlmClient,
	say,
} from "../../../../src/adapters/llm/scripted.js";
import {
	type VoiceAdapter,
	VoiceAdapterError,
} from "../../../../src/adapters/voice/port.js";
import {
	buildPhoneApp,
	type PhoneAppDeps,
} from "../../../../src/http/phone/app.js";
import { getCallRecord } from "../../../../src/services/call_record.js";
import {
	BRAIN_TOKEN,
	type BrainFixture,
	createBrainFixture,
	parseNdjson,
} from "../brain_support.js";

const HOST = "127.0.0.1:4310";
const GET = { host: HOST };
const POST = {
	host: HOST,
	origin: `http://${HOST}`,
	"content-type": "application/json",
};

const open: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
	for (const o of open.splice(0).reverse()) await o.close();
});

async function phone(
	steps: ConstructorParameters<typeof ScriptedLlmClient>[0] = [],
	overrides: Partial<PhoneAppDeps> = {},
) {
	const brain: BrainFixture = await createBrainFixture({
		llm: new ScriptedLlmClient(steps),
	});
	open.push(brain);
	await brain.app.listen({ host: "127.0.0.1", port: 0 });
	const port = (brain.app.server.address() as AddressInfo).port;
	const app = buildPhoneApp({
		host: HOST,
		brain_url: `http://127.0.0.1:${port}`,
		brain_token: BRAIN_TOKEN,
		caller_id: "+14165550123",
		business_name: "Birchline Builders",
		timezone: "America/Toronto",
		model: "test-model",
		record: (id) => getCallRecord(brain.deps, id),
		...overrides,
	});
	open.push(app);
	return { app, brain };
}

async function startCall(app: ReturnType<typeof buildPhoneApp>, body = {}) {
	const res = await app.inject({
		method: "POST",
		url: "/api/calls",
		headers: POST,
		payload: body,
	});
	const lines = parseNdjson(res.body);
	return { res, lines, id: String(lines[0]?.call_id) };
}

describe("the test phone's own door", () => {
	it("serves the page, its script and its style with a strict policy", async () => {
		const { app } = await phone();
		const page = await app.inject({ url: "/", headers: GET });
		expect(page.statusCode).toBe(200);
		expect(page.body).toContain("Birchline Builders");
		const csp = String(page.headers["content-security-policy"]);
		expect(csp).toContain("default-src 'none'");
		expect(csp).not.toContain("unsafe-inline");
		for (const url of ["/phone.js", "/capture.js", "/phone.css"]) {
			const res = await app.inject({ url, headers: GET });
			expect(res.statusCode, url).toBe(200);
		}
	});

	it("never sends the brain's token to the browser", async () => {
		const { app } = await phone([{ events: say("Hello.") }]);
		for (const url of [
			"/",
			"/phone.js",
			"/capture.js",
			"/phone.css",
			"/api/config",
		]) {
			const res = await app.inject({ url, headers: GET });
			expect(res.body, url).not.toContain(BRAIN_TOKEN);
		}
		const { res } = await startCall(app);
		expect(res.body).not.toContain(BRAIN_TOKEN);
	});

	it("refuses any other host name (DNS rebinding) and answers nothing to it", async () => {
		const { app } = await phone();
		for (const host of [
			"evil.example",
			"evil.example:4310",
			"127.0.0.1:9999",
		]) {
			const res = await app.inject({ url: "/api/config", headers: { host } });
			expect(res.statusCode, host).toBe(421);
			expect(res.body).not.toContain("Birchline");
		}
	});

	it("refuses a write from another origin, with no origin, or not JSON", async () => {
		const { app, brain } = await phone();
		const tries = [
			{ ...POST, origin: "http://evil.example" },
			{ host: HOST, "content-type": "application/json" },
			{ ...POST, origin: "null" },
		];
		for (const headers of tries) {
			const res = await app.inject({
				method: "POST",
				url: "/api/calls",
				headers,
				payload: "{}",
			});
			expect(res.statusCode).toBe(403);
		}
		const plain = await app.inject({
			method: "POST",
			url: "/api/calls",
			headers: { ...POST, "content-type": "text/plain" },
			payload: "{}",
		});
		expect(plain.statusCode).toBe(415);
		expect(brain.app.brain.activeCalls()).toBe(0);
	});

	it("refuses a read that another site's page started", async () => {
		const { app } = await phone();
		const res = await app.inject({
			url: "/api/config",
			headers: { ...GET, "sec-fetch-site": "cross-site" },
		});
		expect(res.statusCode).toBe(403);
	});

	it("opens from a link on another page, as a whole document only", async () => {
		const { app } = await phone();
		const get = (dest: string, url = "/") =>
			app.inject({
				url,
				headers: {
					...GET,
					"sec-fetch-site": "cross-site",
					"sec-fetch-mode": "navigate",
					"sec-fetch-dest": dest,
				},
			});
		expect((await get("document")).statusCode).toBe(200);
		expect((await get("iframe")).statusCode).toBe(403);
		expect((await get("document", "/api/config")).statusCode).toBe(403);
	});

	it("refuses to be built for a host that is not loopback", async () => {
		expect(() =>
			buildPhoneApp({ host: "0.0.0.0:4310" } as unknown as PhoneAppDeps),
		).toThrow(/loopback/);
	});
});

describe("a call through the test phone", () => {
	it("greets, answers, and shows what was recorded", async () => {
		const lead: LlmEvent[] = [
			{
				type: "tool_call",
				id: "t1",
				name: "create_lead",
				arguments: { kind: "construction", job_type: "deck" },
			},
			{ type: "done" },
		];
		const { app } = await phone([
			{ events: lead },
			{ events: say("I have noted the deck.") },
		]);
		const { lines, id } = await startCall(app);
		expect(lines[0]?.type).toBe("call");
		expect(lines.some((l) => l.type === "say")).toBe(true);
		const res = await app.inject({
			method: "POST",
			url: `/api/calls/${id}/input`,
			headers: POST,
			payload: { kind: "speech", text: "I want a deck." },
		});
		expect(res.statusCode).toBe(200);
		expect(res.body).toContain("I have noted the deck.");
		const record = await app.inject({
			url: `/api/calls/${id}/record`,
			headers: GET,
		});
		expect(record.statusCode).toBe(200);
		const body = record.json();
		expect(body.tools).toEqual([
			expect.objectContaining({ name: "create_lead", status: "ok" }),
		]);
		expect(body.leads).toEqual([
			expect.objectContaining({ job_type: "deck", kind: "construction" }),
		]);
	});

	it("calls from the configured caller ID, or with the number withheld when asked", async () => {
		const { app, brain } = await phone([]);
		const shown = await startCall(app);
		const withheld = await startCall(app, { withheld: true });
		const a = await getCallRecord(brain.deps, shown.id);
		const b = await getCallRecord(brain.deps, withheld.id);
		expect(a.ok && a.value.from_e164).toBe("+14165550123");
		expect(b.ok && b.value.from_e164).toBe(null);
	});

	it("passes a spoken report and an end through, and only known routes", async () => {
		const { app } = await phone([]);
		const { lines, id } = await startCall(app);
		const said = lines.filter((l) => l.type === "say");
		const spoken = await app.inject({
			method: "POST",
			url: `/api/calls/${id}/spoken`,
			headers: POST,
			payload: {
				turn_id: said[0]?.turn_id,
				text: said.map((l) => l.text).join(" "),
				was_interrupted: false,
			},
		});
		expect(spoken.statusCode).toBe(204);
		const end = await app.inject({
			method: "POST",
			url: `/api/calls/${id}/end`,
			headers: POST,
			payload: { reason: "caller_hangup" },
		});
		expect(end.statusCode).toBe(200);
		const odd = await app.inject({
			method: "POST",
			url: `/api/calls/${id}/readyz`,
			headers: POST,
			payload: {},
		});
		expect(odd.statusCode).toBe(404);
	});

	it("an id that is not a uuid never reaches the brain", async () => {
		const { app } = await phone([], {
			brain_url: "http://127.0.0.1:1", // would be a 502 if it were asked
		});
		const res = await app.inject({
			method: "POST",
			url: "/api/calls/..%2F..%2Freadyz/input",
			headers: POST,
			payload: { kind: "silence" },
		});
		expect(res.statusCode).toBe(404);
	});

	it("answers 502 with a code when the brain is not there", async () => {
		const { app } = await phone([], { brain_url: "http://127.0.0.1:1" });
		const { res } = await startCall(app);
		expect(res.statusCode).toBe(502);
		expect(res.json()).toEqual({ code: "brain_unreachable" });
	});

	it("gives the brain's stream up when the page goes away (BR-1)", async () => {
		const { app } = await phone([], {
			fetch_impl: (async (_url: string, init?: RequestInit) => {
				seen = init?.signal ?? undefined;
				return new Response(
					new ReadableStream({
						start: (c) => c.enqueue(new TextEncoder().encode("{}\n")),
					}),
					{ headers: { "content-type": "application/x-ndjson" } },
				);
			}) as typeof fetch,
		});
		let seen: AbortSignal | undefined;
		// A real socket, so the page can leave. The Host check is the app's own.
		await app.listen({ host: "127.0.0.1", port: 0 });
		const port = (app.server.address() as AddressInfo).port;
		const page = http.request({
			host: "127.0.0.1",
			port,
			method: "POST",
			path: "/api/calls",
			headers: POST,
		});
		page.on("error", () => undefined);
		const response = await new Promise<http.IncomingMessage>((resolve) => {
			page.on("response", resolve);
			page.end("{}");
		});
		response.on("error", () => undefined);
		await new Promise((r) => response.once("data", r));
		expect(seen?.aborted).toBe(false);
		page.destroy();
		await vi.waitFor(() => expect(seen?.aborted).toBe(true), 10_000);
	});

	it("a record for a call that is not there is a 404", async () => {
		const { app } = await phone();
		const res = await app.inject({
			url: "/api/calls/00000000-0000-4000-8000-000000000000/record",
			headers: GET,
		});
		expect(res.statusCode).toBe(404);
	});
});

describe("speech", () => {
	const voice = (over: Partial<VoiceAdapter> = {}): VoiceAdapter => ({
		synthesize: async ({ text }) => new TextEncoder().encode(`RIFF:${text}`),
		transcribe: async ({ audio }) => `heard ${audio.byteLength}`,
		...over,
	});

	it("says whether it has a voice", async () => {
		const none = await phone();
		expect(
			(await none.app.inject({ url: "/api/config", headers: GET })).json()
				.voice,
		).toBe(false);
		const some = await phone([], { voice: voice() });
		expect(
			(await some.app.inject({ url: "/api/config", headers: GET })).json()
				.voice,
		).toBe(true);
	});

	it("speaks and hears through the voice adapter", async () => {
		const { app } = await phone([], { voice: voice() });
		const spoken = await app.inject({
			method: "POST",
			url: "/api/speak",
			headers: POST,
			payload: { text: "Hello there." },
		});
		expect(spoken.statusCode).toBe(200);
		expect(spoken.headers["content-type"]).toBe("audio/wav");
		expect(spoken.body).toBe("RIFF:Hello there.");
		const price = await app.inject({
			method: "POST",
			url: "/api/speak",
			headers: POST,
			payload: { text: "That comes to $1,249.50." },
		});
		expect(price.body).toBe(
			"RIFF:That comes to one thousand two hundred forty-nine dollars and fifty cents.",
		);
		const heard = await app.inject({
			method: "POST",
			url: "/api/hear",
			headers: { ...POST, "content-type": "audio/wav" },
			payload: Buffer.from([1, 2, 3, 4]),
		});
		expect(heard.json()).toEqual({ text: "heard 4" });
	});

	it("is a 503 with no voice and a 502 when the voice fails", async () => {
		const none = await phone();
		const off = await none.app.inject({
			method: "POST",
			url: "/api/speak",
			headers: POST,
			payload: { text: "x" },
		});
		expect(off.statusCode).toBe(503);
		const bad = await phone([], {
			voice: voice({
				synthesize: async () => {
					throw new VoiceAdapterError("unavailable");
				},
			}),
		});
		const res = await bad.app.inject({
			method: "POST",
			url: "/api/speak",
			headers: POST,
			payload: { text: "x" },
		});
		expect(res.statusCode).toBe(502);
		expect(res.json()).toEqual({ code: "voice_failed" });
	});
});
