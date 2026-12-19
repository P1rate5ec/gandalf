/**
 * The text channel over HTTP (POST /v1/text/messages): the same kernel, tools, tiers and
 * read-backs as a phone call, for typed messages. A typed yes goes through the existing reply
 * check and only for a read-back the transport says it delivered; STOP is handled by code.
 */
import { asc } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import {
	ScriptedLlmClient,
	type ScriptedStep,
	say,
} from "../../../src/adapters/llm/scripted.js";
import {
	type ReplyJudgeStep,
	ScriptedReplyJudge,
} from "../../../src/adapters/reply_judge/scripted.js";
import {
	auditEvents,
	calls,
	callTurns,
	consentRecords,
	contacts,
	ownerAlerts,
	tasks,
} from "../../../src/db/schema.js";
import type { BrainApp, BrainAppDeps } from "../../../src/http/brain/app.js";
import { createTestDeps } from "../services/support.js";
import {
	AUTH,
	type BrainFixture,
	createBrainFixture,
} from "./brain_support.js";

const PHONE = "+14165550123";
const save: ScriptedStep = {
	events: [
		{
			type: "tool_call",
			id: "s1",
			name: "save_caller_details",
			arguments: { full_name: "Ana Lima", phone: "416 555 0123" },
		},
	],
};
const words = (text: string): ScriptedStep => ({ events: say(text) });
const nothing: ScriptedStep = { events: [{ type: "done" }] };

interface Reply {
	call_id: string | null;
	turn_id: string | null;
	replies: string[];
	ended: boolean;
	stopped: boolean;
}

let fx: BrainFixture | undefined;
let closeDeps: (() => Promise<void>) | undefined;
afterEach(async () => {
	await fx?.close();
	await closeDeps?.();
	fx = undefined;
	closeDeps = undefined;
});

async function open(
	steps: ScriptedStep[],
	options: {
		judge?: ReplyJudgeStep[];
		config?: Record<string, unknown>;
		app?: Partial<BrainAppDeps>;
	} = {},
) {
	const deps = await createTestDeps({
		locale: { default_country: "CA" },
		...options.config,
	});
	closeDeps = () => deps.close();
	const llm = new ScriptedLlmClient(steps);
	fx = await createBrainFixture({ services: deps });
	const judge = new ScriptedReplyJudge(options.judge ?? []);
	const app = fx.build({ llm, reply_judge: judge, ...options.app });
	await app.ready();
	let n = 0;
	const post = (over: Record<string, unknown>, headers: object = AUTH) =>
		app.inject({
			method: "POST",
			url: "/v1/text/messages",
			headers: { ...headers },
			payload: {
				channel: "sms",
				conversation_id: "c-1",
				message_id: `m-${++n}`,
				from_e164: PHONE,
				...over,
			},
		});
	const text = async (
		body: string,
		over: Record<string, unknown> = {},
	): Promise<Reply> => {
		const res = await post({ text: body, ...over });
		expect(res.statusCode, res.body).toBe(200);
		return res.json() as Reply;
	};
	return { deps, llm, judge, app, post, text };
}
const consents = async (app: {
	db: Awaited<ReturnType<typeof createTestDeps>>["db"];
}) =>
	(
		await app.db
			.select()
			.from(consentRecords)
			.orderBy(asc(consentRecords.createdAt))
	)
		.filter((r) => r.kind === "sms")
		.map((r) => r.status);

describe("a text conversation", () => {
	test("opens with the disclosure, answers, and is stored as one conversation", async () => {
		const { deps, llm, text } = await open([
			words("Sure, what room is it?"),
			words("Got it."),
		]);
		const first = await text("Do you do renovations?");
		expect(first.replies.join(" ")).toContain("automated");
		expect(first.replies.join(" ")).toContain("Sure, what room is it?");
		expect(first.replies.join(" ")).not.toContain("calling");
		expect(first).toMatchObject({ ended: false, stopped: false });
		const second = await text("The kitchen", { in_reply_to: first.turn_id });
		expect(second.replies).toEqual(["Got it."]);
		expect(second.call_id).toBe(first.call_id);
		const rows = await deps.db.select().from(calls);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ provider: "text_sms", fromE164: PHONE });
		const turns = await deps.db
			.select()
			.from(callTurns)
			.orderBy(asc(callTurns.seq));
		expect(turns.filter((t) => t.role === "caller").map((t) => t.text)).toEqual(
			["Do you do renovations?", "The kitchen"],
		);
		const system = llm.requests[0]?.system ?? "";
		expect(system).toContain("text messages");
		expect(system).not.toContain("live phone call");
		expect(system).not.toContain("speech recognition");
	});

	test("the same bearer token guards it; bad bodies are refused", async () => {
		const { post, deps } = await open([]);
		expect((await post({ text: "hi" }, {})).statusCode).toBe(401);
		expect(
			(await post({ text: "hi" }, { authorization: "Bearer wrong" }))
				.statusCode,
		).toBe(401);
		for (const bad of [
			{ text: "" },
			{ text: "x".repeat(2001) },
			{ text: "hi", channel: "voice" },
			{ text: "hi", from_e164: "anonymous" },
			{ text: "hi", from_e164: null },
			{ text: "hi", extra: 1 },
			{ text: "hi", conversation_id: "" },
			// A web visitor has no verified number to be recognised by.
			{ text: "hi", channel: "web_chat" },
		])
			expect(
				(await post(bad)).statusCode,
				JSON.stringify(bad).slice(0, 80),
			).toBe(400);
		expect(await deps.db.select().from(calls)).toEqual([]);
	});

	test("a web chat has no caller ID", async () => {
		const { deps, text, llm } = await open([words("Hello.")]);
		await text("hi there", { channel: "web_chat", from_e164: null });
		expect((await deps.db.select().from(calls))[0]?.fromE164).toBeNull();
		expect(llm.requests[0]?.system).toContain("no caller ID");
	});

	test("a delivered message retried by the provider is answered once", async () => {
		const { deps, text, llm } = await open([words("Hello.")]);
		const [a, b] = await Promise.all([
			text("hi", { message_id: "dup" }),
			text("hi", { message_id: "dup" }),
		]);
		expect(b).toEqual(a);
		expect(llm.requests).toHaveLength(1);
		expect(await deps.db.select().from(calls)).toHaveLength(1);
	});

	test("two messages at once are handled in order, never refused", async () => {
		const { text } = await open([words("One."), words("Two.")]);
		const [a, b] = await Promise.all([text("first"), text("second")]);
		expect(a.replies.join(" ")).toContain("One.");
		expect(b.replies).toEqual(["Two."]);
	});

	test("a conversation stays with the number that started it", async () => {
		const { post, text } = await open([words("Hello.")]);
		await text("hi");
		const res = await post({ text: "hi", from_e164: "+14165550188" });
		expect(res.statusCode).toBe(409);
	});

	test("text conversations are capped below the live-call limit, so texts never take the phone lines", async () => {
		const { post, text, app } = await open([words("Hello.")], {
			app: { limits: { max_active_calls: 2 } },
		});
		await text("hi");
		const res = await post({
			text: "hi",
			conversation_id: "c-2",
			from_e164: "+14165550188",
		});
		expect(res.statusCode).toBe(429);
		expect(app.brain.activeCalls()).toBe(1);
	});

	test("a long conversation is not closed by the phone's minutes limit; an idle one starts again", async () => {
		const { deps, text, app } = await open(
			[words("One."), words("Two."), words("Three.")],
			{ config: { limits: { max_call_minutes: 5 } } },
		);
		const a = await text("first");
		deps.clock.advance(10 * 60_000);
		const b = await text("second");
		expect(b.replies).toEqual(["Two."]);
		deps.clock.advance(20 * 60_000);
		await app.brain.sweepIdle();
		const c = await text("third");
		expect(c.call_id).not.toBe(a.call_id);
		expect(c.replies.join(" ")).toContain("Three.");
	});
});

describe("read-backs", () => {
	test("a typed yes to a delivered read-back saves the details, through the reply check", async () => {
		const { deps, text, judge } = await open([save, nothing], {
			judge: ["agreed"],
		});
		const proposed = await text("I'm Ana Lima, 416 555 0123");
		expect(proposed.replies.join(" ")).toContain("Ana Lima");
		expect(await deps.db.select().from(contacts)).toEqual([]);
		// Not a plain yes: the judge is asked about the exact read-back, as on a call.
		await text("Yes, that all looks right", {
			in_reply_to: proposed.turn_id,
		});
		expect(judge.requests.map((r) => r.reply)).toEqual([
			"Yes, that all looks right",
		]);
		expect(await deps.db.select().from(contacts)).toMatchObject([
			{ fullName: "Ana Lima", phoneE164: PHONE },
		]);
	});

	test("a plain typed yes is enough", async () => {
		const { deps, text } = await open([save, nothing]);
		const proposed = await text("I'm Ana Lima, 416 555 0123");
		await text("yes", { in_reply_to: proposed.turn_id });
		expect(await deps.db.select().from(contacts)).toHaveLength(1);
	});

	test("a yes that does not answer the delivered message saves nothing", async () => {
		for (const in_reply_to of [
			undefined,
			null,
			"00000000-0000-4000-8000-00000000ffff",
		]) {
			const { deps, text } = await open(
				[save, words("Okay."), words("Okay.")],
				{
					judge: ["agreed"],
				},
			);
			await text("I'm Ana Lima, 416 555 0123");
			await text("yes", in_reply_to === undefined ? {} : { in_reply_to });
			expect(await deps.db.select().from(contacts)).toEqual([]);
			await fx?.close();
			await closeDeps?.();
			fx = undefined;
			closeDeps = undefined;
		}
	});

	test("a no saves nothing", async () => {
		const { deps, text } = await open([save, words("What should I change?")], {
			judge: ["declined"],
		});
		const proposed = await text("I'm Ana Lima, 416 555 0123");
		await text("no, it's wrong", { in_reply_to: proposed.turn_id });
		expect(await deps.db.select().from(contacts)).toEqual([]);
	});
});

describe("what a text cannot do", () => {
	test("no transfer: the model is told it is unavailable", async () => {
		const { text, llm } = await open(
			[
				{
					events: [
						{
							type: "tool_call",
							id: "t1",
							name: "transfer_to_human",
							arguments: { reason: "caller_request" },
						},
					],
				},
				nothing,
			],
			{ config: { handoff: { transfer_target_e164: "+14165550177" } } },
		);
		const reply = await text("can I talk to someone");
		expect(reply.replies.join(" ")).toContain("call you back");
		expect(JSON.stringify(llm.requests)).toContain("text_channel");
		expect(JSON.stringify(reply)).not.toContain("+14165550177");
	});

	test("an emergency gets the code's script with no model call, the urgent task and the alert", async () => {
		const { deps, text, llm } = await open([]);
		const reply = await text("I smell gas in here");
		expect(reply.replies.join(" ")).toContain("local emergency number");
		expect(llm.requests).toHaveLength(0);
		expect((await deps.db.select().from(tasks))[0]?.kind).toBe("urgent");
		expect(await deps.db.select().from(ownerAlerts)).toHaveLength(1);
	});

	test("a card number never reaches the model or the store", async () => {
		const { deps, text, llm } = await open([words("Okay.")]);
		await text("my card is 4111 1111 1111 1111");
		expect(JSON.stringify(llm.requests)).not.toContain("4111");
		// The stored turns hold timings such as total_ms 114.754111, so look for the card's own
		// digits (any part of it), not for "4111" alone.
		const stored = JSON.stringify(await deps.db.select().from(callTurns));
		expect(stored).not.toMatch(/4111\D{0,3}1111/);
		expect(stored).not.toMatch(/1111\D{0,3}1111/);
		expect(stored).not.toContain("my card is 4111");
	});
});

describe("STOP, HELP and START are handled by code", () => {
	test.each(["STOP", "stop.", "Unsubscribe", "S T O P"])(
		"%s ends it with one line, no model, and is recorded",
		async (word) => {
			const { deps, text, llm, app } = await open([words("Hello.")]);
			await text("hi");
			const reply = await text(word);
			expect(reply).toMatchObject({ ended: true, stopped: true });
			expect(reply.replies).toHaveLength(1);
			expect(reply.replies[0]).toContain("START");
			expect(llm.requests).toHaveLength(1);
			expect(app.brain.activeCalls()).toBe(0);
			expect(await consents(deps)).toEqual(["declined"]);
			const actions = (await deps.db.select().from(auditEvents)).map(
				(a) => a.action,
			);
			expect(actions).toContain("text_opt_out_recorded");
		},
	);

	test("STOP as the first message is recorded too", async () => {
		const { deps, text, llm } = await open([]);
		const reply = await text("STOP");
		expect(reply.stopped).toBe(true);
		expect(llm.requests).toHaveLength(0);
		expect(await consents(deps)).toEqual(["declined"]);
		expect((await deps.db.select().from(calls))[0]?.endedAt).not.toBeNull();
	});

	test("after STOP nothing is answered, the words are kept for the team, and START turns it back on", async () => {
		const { deps, text, llm } = await open([words("Hello again.")]);
		await text("STOP");
		deps.clock.advance(60_000);
		// A new conversation, as after a restart: the record decides, not memory.
		const silent = await text("Is my deck done?", { conversation_id: "c-9" });
		expect(silent).toMatchObject({ replies: [], stopped: true });
		expect(llm.requests).toHaveLength(0);
		const [task] = await deps.db.select().from(tasks);
		expect(task?.title).toContain("opted out");
		expect(JSON.stringify(await deps.db.select().from(callTurns))).toContain(
			"Is my deck done?",
		);
		const again = await text("I smell gas", { conversation_id: "c-9" });
		expect(again.replies).toEqual([]);
		expect(await deps.db.select().from(ownerAlerts)).toHaveLength(1);
		deps.clock.advance(60_000);
		const start = await text("START", { conversation_id: "c-9" });
		expect(start).toMatchObject({ stopped: false });
		expect(start.replies).toHaveLength(1);
		expect(await consents(deps)).toEqual(["declined", "given"]);
		const back = await text("hi", { conversation_id: "c-9" });
		expect(back.replies.join(" ")).toContain("Hello again.");
	});

	test("words that may be a STOP are answered and told how to stop", async () => {
		const { deps, text } = await open([
			words("What would you like to change?"),
		]);
		const reply = await text("cancel my appointment please");
		expect(reply.stopped).toBe(false);
		expect(reply.replies.at(-1)).toBe("Reply STOP to stop these texts.");
		expect(await consents(deps)).toEqual([]);
	});

	test("HELP gets a fixed line with no model call", async () => {
		const { text, llm } = await open([]);
		const reply = await text("HELP");
		expect(reply.replies[0]).toContain("STOP");
		expect(llm.requests).toHaveLength(0);
	});

	test("STOP in a web chat closes the chat; nothing is recorded against a number", async () => {
		const { deps, text } = await open([words("Hello.")]);
		const web = { channel: "web_chat", from_e164: null };
		await text("hi", web);
		expect(await text("stop", web)).toMatchObject({
			ended: true,
			stopped: true,
		});
		expect(await consents(deps)).toEqual([]);
	});

	test("when the opt-out cannot be read nothing automated is sent, except in an emergency", async () => {
		const { app, deps } = await open([]);
		await deps.close();
		closeDeps = undefined;
		const post = (text: string, message_id: string) =>
			(app as BrainApp).inject({
				method: "POST",
				url: "/v1/text/messages",
				headers: AUTH,
				payload: {
					channel: "sms",
					conversation_id: message_id,
					message_id,
					from_e164: PHONE,
					text,
				},
			});
		const quiet = await post("Do you build decks?", "a");
		expect(quiet.statusCode).toBe(200);
		expect((quiet.json() as Reply).replies).toEqual([]);
		const danger = await post("I smell gas", "b");
		expect((danger.json() as Reply).replies.join(" ")).toContain(
			"local emergency number",
		);
	});
});
