import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import {
	ScriptedLlmClient,
	say,
} from "../../../../src/adapters/llm/scripted.js";
import {
	type BrainEvent,
	HttpBrain,
} from "../../../../src/http/carrier/brain.js";
import { until } from "../../../support/until.js";
import { BRAIN_TOKEN, createBrainFixture } from "../brain_support.js";
import { CALL_ID, CALLER, startCarrier } from "./fake_carrier.js";

const servers: Server[] = [];
afterEach(async () => {
	for (const s of servers.splice(0)) {
		s.closeAllConnections();
		await new Promise((done) => s.close(done));
	}
});
async function serve(handler: RequestListener, timeout = 500) {
	const server = createServer(handler);
	servers.push(server);
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	const { port } = server.address() as AddressInfo;
	return new HttpBrain({
		base_url: `http://127.0.0.1:${port}`,
		token: "t",
		request_timeout_ms: timeout,
		ready_timeout_ms: 200,
	});
}
const collect = async (events: AsyncIterable<BrainEvent>) => {
	const all: BrainEvent[] = [];
	for await (const e of events) all.push(e);
	return all;
};
const lines =
	(body: string, status = 200): RequestListener =>
	(_req, res) => {
		res.writeHead(status, { "content-type": "application/x-ndjson" });
		res.end(body);
	};
const input = (b: HttpBrain) =>
	b.input(CALL_ID, { kind: "speech", text: "x" }).then(collect);

describe("HttpBrain", () => {
	test("events it does not know, and fields it does not know, are ignored", async () => {
		const b = await serve(
			lines(
				'{"type":"thinking","x":1}\n{"type":"say","turn_id":"t","text":"Hi","new":2}\n{"type":"turn_end","turn_id":"t","expect":"digits"}\n',
			),
		);
		expect((await input(b)).map((e) => e.type)).toEqual(["say", "turn_end"]);
	});
	test.each([
		[202, "ended"],
		[410, "ended"],
		[404, "ended"],
		[409, "busy"],
		[503, "refused"],
		[401, "refused"],
	])("status %i is %s", async (status, kind) => {
		const b = await serve(lines("", status));
		await expect(input(b)).rejects.toMatchObject({ kind });
	});
	test.each([
		["not json\n", "refused"],
		['{"type":"say"}\n', "refused"],
		['{"type":"say","turn_id":"t","text":"cut', "unreachable"],
	])("a stream of %j is an error, not a turn", async (body, kind) => {
		await expect(input(await serve(lines(body)))).rejects.toMatchObject({
			kind,
		});
	});
	test("a body without end is cut at its bound", async () => {
		const b = await serve(lines(`${"x".repeat(1_100_000)}\n`), 5_000);
		await expect(input(b)).rejects.toMatchObject({ detail: "too_large" });
	});
	test("silence and a refused connection are unreachable, within the deadline", async () => {
		const quiet = await serve(() => undefined);
		await expect(input(quiet)).rejects.toMatchObject({ kind: "unreachable" });
		expect(await quiet.ready()).toBe(false);
		const none = new HttpBrain({ base_url: "http://127.0.0.1:1", token: "t" });
		expect(await none.ready()).toBe(false);
	});
	test("a redirect is not followed, so the token goes nowhere else", async () => {
		const b = await serve((_q, res) => {
			res.writeHead(307, { location: "http://127.0.0.1:1/" });
			res.end();
		});
		await expect(input(b)).rejects.toMatchObject({ kind: "unreachable" });
	});
	test.each(["ftp://x", "http://u:p@x", "http://x/path", "http://x/?a=1"])(
		"the address %s is refused",
		(base_url) => {
			expect(() => new HttpBrain({ base_url, token: "t" })).toThrow(TypeError);
		},
	);
});

test("with the real brain: rings, is greeted, talks, hangs up; the call is recorded as completed", async () => {
	const fx = await createBrainFixture({
		llm: new ScriptedLlmClient([{ events: say("We can help with that.") }]),
	});
	await fx.app.listen({ host: "127.0.0.1", port: 0 });
	const { port } = fx.app.server.address() as AddressInfo;
	const c = await startCarrier({
		brain: new HttpBrain({
			base_url: `http://127.0.0.1:${port}`,
			token: BRAIN_TOKEN,
		}),
	});
	try {
		const { socket } = await c.call("CA77");
		await until(() => socket.finished() === 1);
		expect(socket.spoken()).not.toBe("");
		await c.timer.advance(30_000);
		socket.prompt("What are your hours?");
		await until(() => socket.finished() === 2);
		await c.timer.advance(30_000);
		socket.ws.close(1000);
		let row: Record<string, unknown> | undefined;
		while (row?.ended_at == null) {
			const r = await fx.deps.db.execute(
				sql`select provider, provider_call_id, from_e164, ended_at from calls`,
			);
			row = r.rows[0] as Record<string, unknown>;
			await new Promise((done) => setTimeout(done, 10));
		}
		expect(row).toMatchObject({
			provider: "twilio",
			provider_call_id: "CA77",
			from_e164: CALLER,
		});
		expect(c.spooled).toEqual([]);
	} finally {
		await c.close();
		await fx.close();
	}
});
