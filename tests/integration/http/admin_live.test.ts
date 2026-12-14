// Live now on the computer's pages (D-165): the calls and chats in progress, their words so far,
// and the owner's word into them, behind the login, every write from the pages' own origin.
import { afterEach, beforeEach, expect, test } from "vitest";
import {
	calls,
	callTurns,
	liveCallRequests,
	tasks,
} from "../../../src/db/schema.js";
import { liveRequestsOf } from "../../../src/services/live_requests.js";
import { SCHEDULING_CONFIG } from "../services/support.js";
import {
	type AdminFixture,
	createAdminFixture,
	GOOD_AUTH,
	OWN_ORIGIN,
	XSS_SCRIPT,
} from "./support.js";

let fx: AdminFixture;
let liveId: string;
let chatId: string;
beforeEach(async () => {
	fx = await createAdminFixture(SCHEDULING_CONFIG);
	const now = fx.deps.clock.now();
	const [call] = await fx.deps.db
		.insert(calls)
		.values({
			direction: "inbound",
			provider: "test",
			providerCallId: "live-1",
			fromE164: "+15550100777",
			toE164: "+15550100999",
			startedAt: now,
		})
		.returning();
	const [chat] = await fx.deps.db
		.insert(calls)
		.values({
			direction: "inbound",
			provider: "text_web_chat",
			providerCallId: "live-chat-1",
			startedAt: now,
		})
		.returning();
	liveId = call?.id ?? "";
	chatId = chat?.id ?? "";
	await fx.deps.db.insert(callTurns).values([
		{
			callId: liveId,
			seq: 1,
			role: "caller",
			kind: "speech",
			text: `My gutters overflow ${XSS_SCRIPT}`,
			createdAt: now,
		},
		{
			callId: liveId,
			seq: 2,
			role: "assistant",
			kind: "speech",
			text: "I can help with that.",
			createdAt: now,
		},
	]);
});
afterEach(() => fx.close());

const get = (url: string) =>
	fx.app.inject({ method: "GET", url, headers: { authorization: GOOD_AUTH } });
const post = (url: string, fields: Record<string, string>, origin = true) =>
	fx.app.inject({
		method: "POST",
		url,
		headers: {
			authorization: GOOD_AUTH,
			"content-type": "application/x-www-form-urlencoded",
			...(origin ? OWN_ORIGIN : {}),
		},
		payload: new URLSearchParams(fields).toString(),
	});
const requestsOf = (id: string) =>
	fx.deps.db
		.select()
		.from(liveCallRequests)
		.then((rows) => rows.filter((r) => r.callId === id));

test("the list shows the calls in progress and not the ended one", async () => {
	const page = await get("/live");
	expect(page.statusCode).toBe(200);
	expect(page.body).toContain(`/live/${liveId}`);
	expect(page.body).toContain(`/live/${chatId}`);
	expect(page.body).not.toContain(`/live/${fx.callId}`);
	expect(page.body).toContain("Refresh");
});

test("one call: its words escaped, a line queued, refusals in plain words", async () => {
	const page = await get(`/live/${liveId}`);
	expect(page.statusCode).toBe(200);
	expect(page.body).toContain("My gutters overflow");
	expect(page.body).not.toContain(XSS_SCRIPT);
	expect(page.body).toContain("I&#39;ll call them back now");
	expect(page.body).not.toContain("Take the chat over");

	const sent = await post(`/live/${liveId}/say`, {
		text: "Someone can come Tuesday morning.",
	});
	expect(sent.statusCode).toBe(303);
	expect(sent.headers.location).toBe(`/live/${liveId}`);
	const [row] = await requestsOf(liveId);
	expect(row).toMatchObject({
		kind: "say",
		text: "Someone can come Tuesday morning.",
		requestedVia: "inspection_ui",
	});
	expect((await get(`/live/${liveId}`)).body).toContain(
		"Waiting for the next turn",
	);

	const figure = await post(`/live/${liveId}/say`, {
		text: "It will cost $450.",
	});
	expect(figure.statusCode).toBe(422);
	expect(figure.body).toContain("Send the figure in a quote instead");
	const take = await post(`/live/${liveId}/take-over`, {});
	expect(take.statusCode).toBe(409);
	expect(take.body).toContain("Only a web chat can be taken over");
	expect(await requestsOf(liveId)).toHaveLength(1);
});

test("call them back: a task for the owner, the call wraps up, asked once", async () => {
	const asked = await post(`/live/${liveId}/callback`, {});
	expect(asked.statusCode).toBe(303);
	const [task] = (await fx.deps.db.select().from(tasks)).filter(
		(t) => t.callId === liveId,
	);
	expect(task).toMatchObject({
		kind: "callback",
		title: "You said you'd call them back now",
	});
	const again = await post(`/live/${liveId}/callback`, {});
	expect(again.statusCode).toBe(409);
	expect(again.body).toContain("already");
	expect(await requestsOf(liveId)).toHaveLength(1);
});

test("a web chat is taken over and handed back", async () => {
	expect((await post(`/live/${chatId}/callback`, {})).statusCode).toBe(409);
	expect((await post(`/live/${chatId}/hand-back`, {})).statusCode).toBe(409);
	expect((await post(`/live/${chatId}/take-over`, {})).statusCode).toBe(303);
	const asked = await get(`/live/${chatId}`);
	expect(asked.body).toContain("Hand back to the receptionist");
	expect(asked.body).not.toContain("You hold this chat");
	expect((await post(`/live/${chatId}/take-over`, {})).statusCode).toBe(409);
	// The brain carries it out at the chat's next turn.
	const [take] = await requestsOf(chatId);
	await liveRequestsOf(fx.deps).settle(take?.id ?? "", chatId, "said");
	const held = await get(`/live/${chatId}`);
	expect(held.body).toContain("You hold this chat");
	expect((await post(`/live/${chatId}/hand-back`, {})).statusCode).toBe(303);
	expect((await requestsOf(chatId)).map((r) => r.kind)).toEqual([
		"take_over",
		"hand_back",
	]);
});

test("refused without the login or from another origin; unknown ids are not found", async () => {
	const noLogin = await fx.app.inject({ method: "GET", url: "/live" });
	expect(noLogin.statusCode).toBe(401);
	const foreign = await post(`/live/${liveId}/callback`, {}, false);
	expect(foreign.statusCode).toBe(403);
	expect(await requestsOf(liveId)).toEqual([]);
	expect((await get("/live/not-a-uuid")).statusCode).toBe(404);
	expect(
		(await get("/live/00000000-0000-4000-8000-000000000000")).statusCode,
	).toBe(404);
	const ended = await get(`/live/${fx.callId}`);
	expect(ended.statusCode).toBe(200);
	expect(ended.body).toContain("has ended");
	expect(
		(await post(`/live/${fx.callId}/say`, { text: "Hi" })).statusCode,
	).toBe(409);
});
