import type { AddressInfo } from "node:net";
import { describe, expect, test } from "vitest";
import {
	ScriptedLlmClient,
	type ScriptedStep,
	say,
} from "../../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../../src/adapters/reply_judge/scripted.js";
import { calls, contacts } from "../../../../src/db/schema.js";
import { SITE_LIMITS } from "../../../../src/http/site/limits.js";
import { AUTH, createBrainFixture } from "../brain_support.js";
import {
	closeLater,
	freshDeps,
	HOST,
	ORIGIN,
	SITE_CONFIG,
	site,
	Visitor,
} from "./site_support.js";

const SITE_TOKEN = ["site", "token", "for", "tests", "0123456789"].join("-");
const words = (text: string): ScriptedStep => ({ events: say(text) });
const save: ScriptedStep = {
	events: [
		{
			type: "tool_call",
			id: "s1",
			name: "save_caller_details",
			arguments: { full_name: "Ana Lima", phone: "519 555 0123" },
		},
	],
};
const nothing: ScriptedStep = { events: [{ type: "done" }] };

async function withBrain(steps: ScriptedStep[]) {
	const services = await freshDeps(SITE_CONFIG);
	const fx = await createBrainFixture({ services });
	closeLater(fx);
	const app = fx.build({
		llm: new ScriptedLlmClient(steps),
		reply_judge: new ScriptedReplyJudge([]),
		site_token: SITE_TOKEN,
	});
	await app.listen({ host: "127.0.0.1", port: 0 });
	const port = (app.server.address() as AddressInfo).port;
	const seen: { url: string; body: Record<string, unknown> }[] = [];
	const s = await site(SITE_CONFIG, {
		chat: {
			brain_url: `http://127.0.0.1:${port}`,
			token: SITE_TOKEN,
			fetch_impl: (async (url: string, init: RequestInit) => {
				seen.push({ url, body: JSON.parse(String(init.body)) });
				return fetch(url, init);
			}) as typeof fetch,
		},
	});
	return { s, brain: app, seen, db: services.db };
}

let n = 0;
async function post(v: Visitor, url: string, body: object, headers = {}) {
	const res = await v.app.inject({
		method: "POST",
		url,
		remoteAddress: v.ip,
		headers: {
			host: HOST,
			origin: ORIGIN,
			...(v.cookie ? { cookie: v.cookie } : {}),
			...headers,
		},
		payload: body,
	});
	const set = res.headers["set-cookie"];
	if (typeof set === "string") v.cookie = set.split(";")[0] ?? "";
	return {
		status: res.statusCode,
		body: res.json() as Record<string, unknown>,
		raw: res.body,
	};
}
async function chat(s: { app: Visitor["app"] }, ip?: string) {
	const v = new Visitor(s.app, ip);
	const opened = await post(v, "/chat/open", {});
	const token = String(opened.body.token);
	const write = (text: string, over: object = {}) =>
		post(v, "/chat/messages", {
			token,
			message_id: `message-${++n}`,
			text,
			in_reply_to: null,
			...over,
		});
	return { v, opened, token, write };
}

describe("the brain's token for the website", () => {
	test("opens web chat and nothing else", async () => {
		const { brain } = await withBrain([words("Hello.")]);
		const ask = (url: string, payload: object, token = SITE_TOKEN) =>
			brain.inject({
				method: "POST",
				url,
				headers: { authorization: `Bearer ${token}` },
				payload,
			});
		const message = { conversation_id: "c", message_id: "m", text: "hi" };
		expect(
			(await ask("/v1/text/messages", { ...message, channel: "web_chat" }))
				.statusCode,
		).toBe(200);
		expect(
			(
				await ask("/v1/text/messages", {
					...message,
					channel: "sms",
					from_e164: "+15195550100",
				})
			).statusCode,
		).toBe(403);
		expect((await ask("/v1/calls", {})).statusCode).toBe(401);
		expect(
			(
				await brain.inject({
					url: "/readyz",
					headers: { authorization: `Bearer ${SITE_TOKEN}` },
				})
			).statusCode,
		).toBe(401);
		expect(
			(await ask("/v1/text/messages", message, "wrong-token-wrong-token"))
				.statusCode,
		).toBe(401);
	});
	test("may not be the brain's own, or short", async () => {
		const fx = await createBrainFixture({ services: await freshDeps({}) });
		closeLater(fx);
		for (const site_token of [AUTH.authorization.slice(7), "short"])
			expect(() => fx.build({ site_token })).toThrow(/BRAIN_SITE_TOKEN/);
	});
});

describe("the chat", () => {
	test("says what it is before anything is written, on the page and when it opens", async () => {
		const { s } = await withBrain([]);
		const page = await new Visitor(s.app).get("/chat");
		expect(page.body).toContain("automated AI assistant");
		expect(page.body).toContain("<noscript>");
		const { opened } = await chat(s);
		expect(String(opened.body.disclosure)).toContain("automated");
		expect((await new Visitor(s.app).get("/")).body).toContain('href="/chat"');
	});
	test("answers, keeps one conversation per visitor, and shows no token or id of the brain", async () => {
		const { s, seen, db } = await withBrain([
			words("What room is it?"),
			words("Got it."),
			words("Hello you."),
		]);
		const a = await chat(s);
		const first = await a.write("Do you do stairs?");
		expect(first.status).toBe(200);
		expect((first.body.replies as string[]).join(" ")).toContain(
			"What room is it?",
		);
		expect(Object.keys(first.body).sort()).toEqual([
			"ended",
			"replies",
			"turn_id",
		]);
		await a.write("The hall", { in_reply_to: first.body.turn_id });
		const b = await chat(s);
		await b.write("Hi");
		const ids = seen.map((r) => String(r.body.conversation_id));
		expect(ids[0]).toBe(ids[1]);
		expect(ids[2]).not.toBe(ids[0]);
		expect(ids[0]).toMatch(/^[\w-]{43}$/);
		const rows = await db.select().from(calls);
		expect(rows.map((r) => r.provider)).toEqual([
			"text_web_chat",
			"text_web_chat",
		]);
		for (const text of [first.raw, a.opened.raw]) {
			expect(text).not.toContain(SITE_TOKEN);
			expect(text).not.toContain(ids[0]);
			for (const row of rows) expect(text).not.toContain(row.id);
		}
		expect(a.v.cookie).not.toContain(ids[0]);
	});
	test("a read-back is agreed to only with the reply the page showed", async () => {
		const { s, db } = await withBrain([save, nothing, words("Anything else?")]);
		const a = await chat(s);
		const read = await a.write("I'm Ana Lima, 519 555 0123");
		expect((read.body.replies as string[]).join(" ")).toMatch(/Ana/);
		const unseen = await a.write("yes");
		expect(
			(await db.select().from(contacts)).filter(
				(c) => c.phoneVerifiedAt !== null,
			),
		).toEqual([]);
		await a.write("yes", {
			in_reply_to: unseen.body.turn_id ?? read.body.turn_id,
		});
		const [saved] = (await db.select().from(contacts)).filter(
			(c) => c.phoneVerifiedAt !== null,
		);
		expect(saved).toMatchObject({
			fullName: "Ana Lima",
			phoneE164: "+15195550123",
		});
	});
	test("a message sent again is answered once", async () => {
		const { s, db } = await withBrain([words("Hello.")]);
		const a = await chat(s);
		const one = await a.write("hi", { message_id: "same-message" });
		const two = await a.write("hi", { message_id: "same-message" });
		expect(two.body).toEqual(one.body);
		expect(await db.select().from(calls)).toHaveLength(1);
	});
	test("another visitor's token, none, a foreign origin and bad bodies go nowhere", async () => {
		const { s, seen } = await withBrain([]);
		const a = await chat(s);
		const b = await chat(s);
		expect((await b.write("hi", { token: a.token })).status).toBe(403);
		expect(
			(
				await post(new Visitor(s.app), "/chat/messages", {
					token: a.token,
					message_id: "m-12345678",
					text: "x",
					in_reply_to: null,
				})
			).status,
		).toBe(403);
		const foreign = await s.app.inject({
			method: "POST",
			url: "/chat/messages",
			headers: {
				host: HOST,
				origin: "https://evil.example",
				cookie: a.v.cookie,
			},
			payload: {},
		});
		expect(foreign.statusCode).toBe(403);
		for (const over of [
			{ text: "" },
			{ text: "x".repeat(2001) },
			{ conversation_id: "other" },
			{ message_id: "a b" },
			{ channel: "sms" },
		])
			expect((await a.write("hi", over)).status).toBe(400);
		expect(seen).toEqual([]);
	});
	test("limits per address, and a brain that is away loses nothing silently", async () => {
		const down = await site(SITE_CONFIG, {
			chat: { brain_url: "http://127.0.0.1:1", token: SITE_TOKEN },
		});
		const a = await chat(down);
		const failed = await a.write("hello");
		expect(failed.status).toBe(502);
		expect(String(failed.body.words)).toContain("request form");
		for (let i = 1; i < SITE_LIMITS.chat_message.max; i++)
			await a.write("hello");
		expect((await a.write("hello")).status).toBe(429);
		for (let i = 1; i < SITE_LIMITS.chat_open.max; i++) await chat(down);
		expect((await chat(down)).opened.status).toBe(429);
		expect((await chat(down, "198.51.100.4")).opened.status).toBe(200);
	});
	test("without a token there is no chat and no page speaks of one", async () => {
		const s = await site();
		expect((await new Visitor(s.app).get("/chat")).status).toBe(404);
		for (const url of ["/", "/contact", "/privacy"])
			expect((await new Visitor(s.app).get(url)).body).not.toMatch(/chat/i);
	});
});
