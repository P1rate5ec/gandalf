import type { AddressInfo } from "node:net";
import { describe, expect, test } from "vitest";
import {
	ScriptedLlmClient,
	type ScriptedStep,
	say,
} from "../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import { liveRequestsOf } from "../../../src/services/live_requests.js";
import {
	askCallback,
	askHold,
	askSay,
	listLiveCalls,
	liveCallView,
} from "../../../src/services/office/live_feed.js";
import { createBrainFixture } from "../http/brain_support.js";
import {
	closeLater,
	freshDeps,
	HOST,
	ORIGIN,
	SITE_CONFIG,
	site,
	Visitor,
} from "../http/site/site_support.js";

/*
 * D-165: the owner takes a web chat over. The visitor's page polls /chat/updates; the site asks the
 * brain, which carries out the owner's requests; while he holds the chat the model says nothing.
 */

const SITE_TOKEN = ["site", "token", "for", "livecalls", "0123456789"].join(
	"-",
);
const words = (text: string): ScriptedStep => ({ events: say(text) });

async function setUp(steps: ScriptedStep[]) {
	const services = await freshDeps(SITE_CONFIG);
	const fx = await createBrainFixture({ services });
	closeLater(fx);
	const brain = fx.build({
		llm: new ScriptedLlmClient(steps),
		reply_judge: new ScriptedReplyJudge([]),
		site_token: SITE_TOKEN,
		live_requests: liveRequestsOf(services),
	});
	await brain.listen({ host: "127.0.0.1", port: 0 });
	const port = (brain.server.address() as AddressInfo).port;
	const s = await site(SITE_CONFIG, {
		chat: { brain_url: `http://127.0.0.1:${port}`, token: SITE_TOKEN },
	});
	const v = new Visitor(s.app);
	const post = async (url: string, body: object) => {
		const res = await v.app.inject({
			method: "POST",
			url,
			remoteAddress: v.ip,
			headers: {
				host: HOST,
				origin: ORIGIN,
				...(v.cookie ? { cookie: v.cookie } : {}),
			},
			payload: body,
		});
		const set = res.headers["set-cookie"];
		if (typeof set === "string") v.cookie = set.split(";")[0] ?? "";
		return {
			status: res.statusCode,
			body: res.json() as Record<string, unknown>,
		};
	};
	const opened = await post("/chat/open", {});
	const token = String(opened.body.token);
	let n = 0;
	const write = (text: string) =>
		post("/chat/messages", {
			token,
			message_id: `message-${++n}`,
			text,
			in_reply_to: null,
		});
	const updates = () => post("/chat/updates", { token });
	return { services, write, updates, post };
}

describe("taking a web chat over", () => {
	test("the owner joins, writes, the model stays quiet, then he hands it back", async () => {
		const { services, write, updates } = await setUp([
			words("Hello! What can I help with?"),
			words("Of course, what size of deck?"),
		]);
		const first = await write("Do you build decks?");
		expect(first.status).toBe(200);
		expect(await updates()).toMatchObject({
			status: 200,
			body: { replies: [], ended: false },
		});

		const [live] = await listLiveCalls(services);
		expect(live).toMatchObject({ channel: "web_chat", taken_over: false });
		const id = String(live?.id);
		expect((await askHold(services, id, "take_over", "owner_phone")).ok).toBe(
			true,
		);
		const joined = await updates();
		expect(joined.body.replies).toEqual([
			"Someone from the team has joined this chat and will answer you here.",
		]);
		expect((await liveCallView(services, id))?.taken_over).toBe(true);

		expect(
			(
				await askSay(
					services,
					id,
					"Hi, this is Bobby. Yes we do!",
					"owner_phone",
				)
			).ok,
		).toBe(true);
		expect((await updates()).body.replies).toEqual([
			"From the team: Hi, this is Bobby. Yes we do!",
		]);

		// While he holds it, the visitor's words reach him and the model answers nothing.
		const held = await write("Great, about 12 by 16 feet.");
		expect(held.body.replies).toEqual([]);
		const view = await liveCallView(services, id);
		expect(view?.turns.map((t) => t.text)).toContain(
			"Great, about 12 by 16 feet.",
		);

		expect((await askHold(services, id, "hand_back", "owner_phone")).ok).toBe(
			true,
		);
		expect((await updates()).body.replies).toEqual([
			"The automated assistant will answer you again from here.",
		]);
		const back = await write("Can someone measure next week?");
		expect(back.body.replies).toEqual(["Of course, what size of deck?"]);
	});

	test("an emergency in a held chat still gets the safety words", async () => {
		const { services, write, updates } = await setUp([words("Hello.")]);
		await write("Hi there");
		const [live] = await listLiveCalls(services);
		await askHold(services, String(live?.id), "take_over", "owner_phone");
		await updates();
		const danger = await write("I smell gas in the basement");
		expect((danger.body.replies as string[]).join(" ").length).toBeGreaterThan(
			0,
		);
	});

	test("a chat with no number cannot be promised a call back; updates need the visitor's token", async () => {
		const { services, write, post } = await setUp([words("Hello.")]);
		await write("Hi");
		const [live] = await listLiveCalls(services);
		const asked = await askCallback(services, String(live?.id), "owner_phone");
		expect(asked.ok).toBe(false);
		expect(asked.ok ? null : asked.error.code).toBe("no_number");
		expect(
			(await post("/chat/updates", { token: "not-the-token" })).status,
		).toBe(403);
	});
});
