import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ManualClock } from "../../../src/adapters/clock/manual.js";
import {
	ScriptedLlmClient,
	type ScriptedStep,
	say,
} from "../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import { BrainHttpError } from "../../../src/http/brain/errors.js";
import {
	DEFAULT_IDLE_SESSION_MS,
	LiveCalls,
} from "../../../src/http/brain/live_calls.js";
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
	return { services, write, updates, post, brain };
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

	afterEach(() => {
		vi.restoreAllMocks();
	});

	test("FL-330: a chat whose call ends just before the owner's turn is told it ended, not that we're down", async () => {
		const { write, updates } = await setUp([words("Hello.")]);
		await write("Hi");
		vi.spyOn(LiveCalls.prototype, "ownerTurn").mockImplementationOnce(() => {
			throw new BrainHttpError(404, "call_not_found");
		});
		const polled = await updates();
		expect(polled.status).toBe(200);
		expect(polled.body).toMatchObject({ replies: [], ended: true });
	});

	test("FL-331: an open chat tab that only polls does not keep an idle call alive", async () => {
		const { services, write, updates, brain } = await setUp([words("Hello.")]);
		await write("Hi");
		expect(brain.brain.activeCalls()).toBe(1);
		const clock = services.clock as ManualClock;
		for (let i = 0; i < 4; i++) {
			clock.advance(DEFAULT_IDLE_SESSION_MS / 4 + 1);
			expect((await updates()).status).toBe(200);
		}
		await brain.brain.sweepIdle();
		// The office feed has its own window; the brain's own session count is what the sweep ends.
		expect(brain.brain.activeCalls()).toBe(0);
		// Review D2: the open tab is told the chat ended, once.
		expect((await updates()).body).toMatchObject({ ended: true });
		expect((await updates()).body).toMatchObject({ ended: false });
	});

	test("FL-331: a poll that carries the owner's words still counts as activity", async () => {
		const { services, write, updates, brain } = await setUp([words("Hello.")]);
		await write("Hi");
		const [live] = await listLiveCalls(services);
		const id = String(live?.id);
		const clock = services.clock as ManualClock;
		await askHold(services, id, "take_over", "owner_phone");
		clock.advance(DEFAULT_IDLE_SESSION_MS - 1000);
		expect((await updates()).body.replies).toHaveLength(1);
		clock.advance(2000);
		await brain.brain.sweepIdle();
		expect(brain.brain.activeCalls()).toBe(1);
	});
});
