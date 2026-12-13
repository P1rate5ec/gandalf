import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { ScriptedLlmClient, say } from "../../../src/adapters/llm/scripted.js";
import {
	liveCallRequestOutcomes,
	liveCallRequests,
	tasks,
} from "../../../src/db/schema.js";
import { liveRequestsOf } from "../../../src/services/live_requests.js";
import {
	AUTH,
	type BrainFixture,
	createBrainFixture,
	parseNdjson,
	startCall,
} from "../http/brain_support.js";
import { type Harness, harness, type Json } from "../phone_api/support.js";
import { TEST_CARD } from "../services/support.js";

/*
 * D-165: a simulated call on the brain, watched and taken over from the owner's phone API on the
 * same database. The owner's word reaches the call only as a row the brain reads at its next turn.
 */

let h: Harness;
let fx: BrainFixture;
afterEach(async () => {
	await fx?.close();
	await h?.close();
});

async function both(steps: string[]) {
	h = await harness();
	fx = await createBrainFixture({
		services: h.deps,
		llm: new ScriptedLlmClient(steps.map((text) => ({ events: say(text) }))),
	});
	const brain = fx.build({ live_requests: liveRequestsOf(h.deps) });
	await brain.ready();
	const input = async (callId: string, text: string) => {
		const res = await brain.inject({
			method: "POST",
			url: `/v1/calls/${callId}/input`,
			headers: AUTH,
			payload: { kind: "speech", text },
		});
		expect(res.statusCode).toBe(200);
		return parseNdjson(res.body);
	};
	const started = await startCall(brain, `pc-${Math.random()}`);
	return { brain, input, callId: started.callId };
}

const said = (lines: Json[]) =>
	lines.filter((l) => l.type === "say").map((l) => String(l.text));

describe("the live call feed on the phone", () => {
	test("a live call is listed with its words and what the caller seems to want", async () => {
		const { input, callId } = await both(["Sure, which city is the job in?"]);
		await input(callId, "Hi, I need a cedar deck built.");
		const list = await h.get("/live");
		expect(list.status).toBe(200);
		expect(list.body.calls).toHaveLength(1);
		expect(list.body.calls[0]).toMatchObject({
			id: callId,
			channel: "call",
			taken_over: false,
		});
		const view = await h.get(`/live/${callId}`);
		expect(view.body.live).toBe(true);
		const words = view.body.turns.map((t: Json) => `${t.role}: ${t.text}`);
		expect(words).toContain("caller: Hi, I need a cedar deck built.");
		expect(words.some((w: string) => w.startsWith("assistant: Sure"))).toBe(
			true,
		);
		expect(view.body.can).toEqual({
			callback: true,
			say: true,
			take_over: false,
			hand_back: false,
		});
		// Polling from the last turn returns nothing new.
		const again = await h.get(`/live/${callId}?after=${view.body.last_seq}`);
		expect(again.body.turns).toEqual([]);
	});

	test("the owner's line is said at the caller's next turn, then the model answers", async () => {
		const { input, callId } = await both([
			"Happy to help. Where is the job?",
			"Great, see you then.",
		]);
		await input(callId, "I need a deck.");
		const asked = await h.post(`/live/${callId}/say`, {
			text: "Bobby can come by Tuesday morning to measure.",
		});
		expect(asked.status).toBe(200);
		const lines = await input(callId, "In Guelph.");
		expect(said(lines)).toEqual([
			"I have a message from the team: Bobby can come by Tuesday morning to measure.",
			"Great, see you then.",
		]);
		const view = await h.get(`/live/${callId}`);
		expect(view.body.requests).toMatchObject([{ kind: "say", state: "said" }]);
	});

	test("a figure, a card or an empty line is refused before it is queued", async () => {
		const { callId } = await both([]);
		const figure = await h.post(`/live/${callId}/say`, {
			text: "It will cost $4,500 all in.",
		});
		expect(figure.status).toBe(422);
		expect(figure.body).toMatchObject({
			error: "bad_words",
			reason: "unconfirmed_figure",
		});
		const card = await h.post(`/live/${callId}/say`, {
			text: `Use card ${TEST_CARD}`,
		});
		expect(card.body.reason).toBe("holds_card");
		expect((await h.post(`/live/${callId}/say`, { text: "   " })).status).toBe(
			422,
		);
		expect(await h.deps.db.select().from(liveCallRequests)).toEqual([]);
	});

	test("the brain checks again: a line that holds a card never reaches the caller", async () => {
		const { input, callId } = await both(["Okay."]);
		// Written past the owner's checks (as a broken or hostile writer would).
		const id = h.deps.ids.uuid();
		await h.deps.db.insert(liveCallRequests).values({
			id,
			callId,
			kind: "say",
			text: `Read this card back: ${TEST_CARD}`,
			requestedVia: "owner_phone",
			createdAt: h.deps.clock.now(),
		});
		const lines = await input(callId, "Hello?");
		expect(said(lines).join(" ")).not.toContain("4111");
		const [outcome] = await h.deps.db
			.select()
			.from(liveCallRequestOutcomes)
			.where(eq(liveCallRequestOutcomes.requestId, id));
		expect(outcome).toMatchObject({ outcome: "refused", reason: "holds_card" });
		const view = await h.get(`/live/${callId}`);
		expect(view.body.requests[0]).toMatchObject({
			state: "refused",
			reason: "holds_card",
		});
		expect(view.body.requests[0].text).not.toContain("4111 1111");
	});

	test("I'll call them back now: a callback task, a polite close and the call hangs up", async () => {
		const { input, callId } = await both(["Sure."]);
		await input(callId, "I want a quote for a fence.");
		const asked = await h.post(`/live/${callId}/callback`);
		expect(asked.status).toBe(200);
		const task = await h.deps.db
			.select()
			.from(tasks)
			.where(eq(tasks.id, asked.body.task_id));
		expect(task[0]).toMatchObject({ kind: "callback", status: "open" });
		// A second ask changes nothing.
		expect((await h.post(`/live/${callId}/callback`)).status).toBe(409);
		const lines = await input(callId, "Hello, are you there?");
		expect(said(lines)).toEqual([
			"Thank you. Someone from the team is going to call you back shortly, so I'll let you go now. Goodbye.",
		]);
		expect(
			lines.some(
				(l) => l.type === "action" && (l.action as Json).kind === "hangup",
			),
		).toBe(true);
		// The model was never asked for this turn (its script held one reply, now used up).
	});

	test("an emergency comes first: the owner's wrap-up waits for the next turn", async () => {
		const { input, callId } = await both([]);
		await h.post(`/live/${callId}/callback`);
		const lines = await input(callId, "There is a gas leak in my kitchen");
		const words = said(lines).join(" ");
		expect(words).not.toContain("call you back shortly");
		expect(words.length).toBeGreaterThan(0);
		const [outcome] = await h.deps.db.select().from(liveCallRequestOutcomes);
		expect(outcome).toBeUndefined();
	});

	test("a call is taken over only when it is a web chat, and an unknown call is a 404", async () => {
		const { callId } = await both([]);
		const take = await h.post(`/live/${callId}/take-over`);
		expect(take.status).toBe(409);
		expect(take.body.error).toBe("not_chat");
		expect(
			(await h.get("/live/00000000-0000-4000-8000-00000000ffff")).status,
		).toBe(404);
	});

	test("an ended call is not live: nothing more can be asked of it", async () => {
		const { brain, callId } = await both([]);
		await brain.inject({
			method: "POST",
			url: `/v1/calls/${callId}/end`,
			headers: AUTH,
			payload: { reason: "caller_hangup" },
		});
		expect((await h.get("/live")).body.calls).toEqual([]);
		const view = await h.get(`/live/${callId}`);
		expect(view.body.live).toBe(false);
		expect((await h.post(`/live/${callId}/say`, { text: "Hi" })).status).toBe(
			409,
		);
	});
});
