import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ManualClock } from "../../../src/adapters/clock/manual.js";
import {
	ScriptedLlmClient,
	type ScriptedStep,
	say,
} from "../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import { calls } from "../../../src/db/schema.js";
import { HELD_CHAT_IDLE_MS } from "../../../src/domain/shared/chat_hold.js";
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
	/** A second brain on the same database and the same address, as after a restart. */
	const restart = async (steps: ScriptedStep[], how: "crash" | "shutdown") => {
		if (how === "shutdown") await brain.close();
		else {
			// The process is gone: nothing is finalized, only the address is free again.
			brain.server.closeAllConnections();
			await new Promise((done) => brain.server.close(done));
		}
		const next = fx.build({
			llm: new ScriptedLlmClient(steps),
			reply_judge: new ScriptedReplyJudge([]),
			site_token: SITE_TOKEN,
			live_requests: liveRequestsOf(services),
		});
		await next.listen({ host: "127.0.0.1", port });
		return next;
	};
	return { services, write, updates, post, brain, restart };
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

	test("FL-338: a held chat that is silent for 15 minutes is not ended, the visitor is not told it ended, and the owner can still write", async () => {
		const { services, write, updates, brain } = await setUp([words("Hello.")]);
		await write("Hi");
		const [live] = await listLiveCalls(services);
		const id = String(live?.id);
		const clock = services.clock as ManualClock;
		await askHold(services, id, "take_over", "owner_phone");
		expect((await updates()).body.replies).toHaveLength(1);
		clock.advance(DEFAULT_IDLE_SESSION_MS + 60_000);
		await brain.brain.sweepIdle();
		expect(brain.brain.activeCalls()).toBe(1);
		expect((await updates()).body).toMatchObject({ replies: [], ended: false });
		// The owner's side still shows it and lets him write.
		expect((await listLiveCalls(services)).map((c) => c.id)).toEqual([id]);
		const view = await liveCallView(services, id);
		expect(view).toMatchObject({ live: true, taken_over: true });
		expect(view?.can).toMatchObject({ say: true, hand_back: true });
		expect(
			(await askSay(services, id, "Sorry for the wait.", "owner_phone")).ok,
		).toBe(true);
		expect((await updates()).body.replies).toEqual([
			"From the team: Sorry for the wait.",
		]);
		const more = await write("No problem.");
		expect(more.body).toMatchObject({ replies: [], ended: false });
	});

	test("FL-338: a held chat with nothing from either side for the hold limit is ended, and the visitor is told once", async () => {
		const { services, write, updates, brain } = await setUp([words("Hello.")]);
		await write("Hi");
		const [live] = await listLiveCalls(services);
		const id = String(live?.id);
		const clock = services.clock as ManualClock;
		await askHold(services, id, "take_over", "owner_phone");
		await updates();
		clock.advance(HELD_CHAT_IDLE_MS - 60_000);
		await brain.brain.sweepIdle();
		expect(brain.brain.activeCalls()).toBe(1);
		expect((await liveCallView(services, id))?.live).toBe(true);
		clock.advance(2 * 60_000);
		expect((await liveCallView(services, id))?.live).toBe(false);
		expect(await listLiveCalls(services)).toEqual([]);
		await brain.brain.sweepIdle();
		expect(brain.brain.activeCalls()).toBe(0);
		expect((await updates()).body).toMatchObject({ ended: true });
	});

	test("FL-338: once handed back, the 15 minute rule applies again", async () => {
		const { services, write, updates, brain } = await setUp([words("Hello.")]);
		await write("Hi");
		const [live] = await listLiveCalls(services);
		const id = String(live?.id);
		const clock = services.clock as ManualClock;
		await askHold(services, id, "take_over", "owner_phone");
		await updates();
		clock.advance(1000);
		await askHold(services, id, "hand_back", "owner_phone");
		expect((await updates()).body.replies).toHaveLength(1);
		clock.advance(DEFAULT_IDLE_SESSION_MS + 1000);
		expect((await liveCallView(services, id))?.live).toBe(false);
		await brain.brain.sweepIdle();
		expect(brain.brain.activeCalls()).toBe(0);
	});

	for (const how of ["crash", "shutdown"] as const)
		test(`FL-261: after a brain restart (${how}) the receptionist stays quiet in a held chat, the owner's word still arrives, and a hand-back gives it back`, async () => {
			const { services, write, updates, restart } = await setUp([
				words("Hello! What can I help with?"),
			]);
			await write("Do you build decks?");
			const [live] = await listLiveCalls(services);
			const id = String(live?.id);
			await askHold(services, id, "take_over", "owner_phone");
			expect((await updates()).body.replies).toHaveLength(1);

			// Requests made in the same millisecond have no order of their own: time moves on.
			const clock = services.clock as ManualClock;
			clock.advance(1000);
			const next = await restart([words("We can come out and measure.")], how);
			expect(next.brain.activeCalls()).toBe(1);
			// The same chat, still his: nothing ended, nothing new begun.
			expect((await liveCallView(services, id))?.ended_at).toBeNull();
			expect((await listLiveCalls(services)).map((c) => c.id)).toEqual([id]);
			// His word reaches the visitor's open tab before the visitor writes again.
			expect(
				(await askSay(services, id, "Yes, we build decks.", "owner_phone")).ok,
			).toBe(true);
			expect((await updates()).body).toMatchObject({
				replies: ["From the team: Yes, we build decks."],
				ended: false,
			});
			const held = await write("Great, about 12 by 16 feet.");
			expect(held.body).toMatchObject({ replies: [], ended: false });
			const view = await liveCallView(services, id);
			expect(view).toMatchObject({ live: true, taken_over: true });
			expect(view?.turns.map((t) => t.text)).toContain(
				"Great, about 12 by 16 feet.",
			);
			expect((await listLiveCalls(services)).map((c) => c.id)).toEqual([id]);

			clock.advance(1000);
			expect((await askHold(services, id, "hand_back", "owner_phone")).ok).toBe(
				true,
			);
			expect((await updates()).body.replies).toEqual([
				"The automated assistant will answer you again from here.",
			]);
			const back = await write("Can someone measure next week?");
			expect(back.body.replies).toEqual(["We can come out and measure."]);
			expect((await liveCallView(services, id))?.taken_over).toBe(false);
		});

	test("FL-261: a chat nobody holds is not rebuilt: after a restart the receptionist answers a new conversation", async () => {
		const { services, write, restart } = await setUp([words("Hello.")]);
		await write("Hi");
		const [live] = await listLiveCalls(services);
		const next = await restart([words("Hello again.")], "shutdown");
		expect(next.brain.activeCalls()).toBe(0);
		expect(
			(await liveCallView(services, String(live?.id)))?.ended_at,
		).not.toBeNull();
		const again = await write("Still there?");
		expect((again.body.replies as string[]).join(" ")).toContain(
			"Hello again.",
		);
	});

	test("FL-261: a chat handed back before the restart is not held after it", async () => {
		const { services, write, updates, restart } = await setUp([
			words("Hello."),
		]);
		await write("Hi");
		const [live] = await listLiveCalls(services);
		const id = String(live?.id);
		await askHold(services, id, "take_over", "owner_phone");
		await updates();
		(services.clock as ManualClock).advance(1000);
		await askHold(services, id, "hand_back", "owner_phone");
		await updates();
		const next = await restart([words("Hello again.")], "crash");
		expect(next.brain.activeCalls()).toBe(0);
		const again = await write("Still there?");
		expect((again.body.replies as string[]).join(" ")).toContain(
			"Hello again.",
		);
	});

	test("FL-261: a hold older than the hold limit at the restart is not rebuilt, and its chat is closed", async () => {
		const { services, write, updates, restart } = await setUp([
			words("Hello."),
		]);
		await write("Hi");
		const [live] = await listLiveCalls(services);
		const id = String(live?.id);
		await askHold(services, id, "take_over", "owner_phone");
		await updates();
		(services.clock as ManualClock).advance(HELD_CHAT_IDLE_MS + 60_000);
		const next = await restart([words("Hello again.")], "crash");
		expect(next.brain.activeCalls()).toBe(0);
		expect((await liveCallView(services, id))?.ended_at).not.toBeNull();
		// FL-416: a hold that lapsed is closed as a limit, not as a provider failure.
		const [row] = await services.db
			.select({ end_reason: calls.endReason })
			.from(calls)
			.where(eq(calls.id, id));
		expect(row?.end_reason).toBe("limit_reached");
		const again = await write("Still there?");
		expect((again.body.replies as string[]).join(" ")).toContain(
			"Hello again.",
		);
	});
});
