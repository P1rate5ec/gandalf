// Lane leadintake (D-188): a call is screened as spam by code when it ends. Nothing is hung up on
// or deleted, and an emergency always wins.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { blockedNumbers, calls, tasks } from "../../../src/db/schema.js";
import {
	auditOf,
	CALLER,
	collect,
	type Harness,
	openSession,
	START,
	said,
} from "./support.js";

let h: Harness;
afterEach(async () => {
	await h.close();
});

async function speak(text: string) {
	return collect(h.session.handleInput({ kind: "speech", text }));
}
async function greeted(options: Parameters<typeof openSession>[0] = {}) {
	h = await openSession(options);
	await collect(h.session.greet());
}
const block = (number = CALLER) =>
	h.db.insert(blockedNumbers).values({
		id: "00000000-0000-4000-8000-00000000b10c",
		phoneE164: number,
		blockedAt: START,
	});
const theCall = async () => (await h.db.select().from(calls))[0];
const taskKinds = async () =>
	(await h.db.select().from(tasks)).map((t) => t.kind);
const auditActions = async () => (await auditOf(h.db)).map((a) => a.action);

describe("a robocall script", () => {
	test("is marked spam, with no task for the owner, and is still answered", async () => {
		await greeted({ steps: [{ events: say("How can I help?") }] });
		const words = said(
			await speak(
				"This is a recorded message about your car's extended warranty.",
			),
		);
		expect(words).toEqual(["How can I help?"]);
		await h.session.end("caller_hangup");
		const call = await theCall();
		expect(call?.spamReason).toBe("spam_phrase");
		expect(call?.summary).toMatch(/^Spam: a sales or robocall script\. /);
		expect(await taskKinds()).toEqual([]);
		expect(await auditActions()).toContain("call_marked_spam");
	});

	test("with screening switched off the call is reviewed as before", async () => {
		await greeted({
			config: { spam: { screening: false } },
			steps: [{ events: say("How can I help?") }],
		});
		await speak("This is a recorded message about your extended warranty.");
		await h.session.end("caller_hangup");
		expect((await theCall())?.spamReason).toBeNull();
		expect(await taskKinds()).toEqual(["review_unverified"]);
	});

	test("the same words in a call that asked for a callback are not spam", async () => {
		await greeted({
			steps: [
				{
					events: [
						{
							type: "tool_call",
							id: "t1",
							name: "request_callback",
							arguments: { reason: "warranty question" },
						},
						{ type: "done" },
					],
				},
				{ events: say("Noted.") },
			],
		});
		await speak("Do you offer an extended warranty on decks? Call me back.");
		await h.session.end("caller_hangup");
		expect((await theCall())?.spamReason).toBeNull();
		expect(await taskKinds()).toContain("callback");
	});
});

describe("a number the owner blocked", () => {
	test("is answered, then marked spam with no review task", async () => {
		await greeted({ steps: [{ events: say("Tell me more.") }] });
		await block();
		await speak("Hi there, I have a question about my driveway");
		await h.session.end("caller_hangup");
		const call = await theCall();
		expect(call?.spamReason).toBe("blocked_number");
		expect(call?.summary).toMatch(/^Spam: a number you blocked\. /);
		expect(await taskKinds()).toEqual([]);
	});

	test("an emergency from it is never spam: the script is said, the alert and the urgent task are made", async () => {
		await greeted({ steps: [{ events: say("Stay safe.") }] });
		await block();
		const words = said(await speak("I smell gas in my basement"));
		expect(words.join(" ")).toContain(h.config.emergency.script_text);
		await h.session.end("caller_hangup");
		const call = await theCall();
		expect(call?.urgent).toBe(true);
		expect(call?.spamReason).toBeNull();
		expect(call?.summary).not.toMatch(/Spam/);
		expect(await taskKinds()).toContain("urgent");
		expect(await auditActions()).not.toContain("call_marked_spam");
	});

	test("another number is not touched by the block", async () => {
		await greeted({ steps: [{ events: say("Tell me more.") }] });
		await block("+14165550999");
		await speak("Hi there, I have a question about my driveway");
		await h.session.end("caller_hangup");
		expect((await theCall())?.spamReason).toBeNull();
		expect(await taskKinds()).toEqual(["review_unverified"]);
	});
});

describe("repeated empty calls from one number", () => {
	const earlier = (n: number, minutesAgo: number) =>
		h.db.insert(calls).values({
			direction: "inbound",
			provider: "test",
			providerCallId: `earlier-${n}`,
			fromE164: CALLER,
			startedAt: new Date(START.getTime() - minutesAgo * 60_000),
			endedAt: new Date(START.getTime() - minutesAgo * 60_000 + 5_000),
			endReason: "caller_hangup",
		});

	test("the call after three of them in a day is spam; after two it is not", async () => {
		await greeted({ steps: [{ events: say("Hello?") }] });
		await earlier(1, 30);
		await earlier(2, 20);
		await speak("Hello hello is anybody there at all");
		await h.session.end("caller_hangup");
		expect((await theCallNow())?.spamReason).toBeNull();
		await h.close();

		await greeted({ steps: [{ events: say("Hello?") }] });
		await earlier(1, 30);
		await earlier(2, 20);
		await earlier(3, 10);
		await speak("Hello hello is anybody there at all");
		await h.session.end("caller_hangup");
		const call = await theCallNow();
		expect(call?.spamReason).toBe("repeat_caller");
		expect(await taskKinds()).toEqual([]);
	});

	test("calls older than the window do not count", async () => {
		await greeted({ steps: [{ events: say("Hello?") }] });
		await earlier(1, 30 * 60);
		await earlier(2, 29 * 60);
		await earlier(3, 28 * 60);
		await speak("Hello hello is anybody there at all");
		await h.session.end("caller_hangup");
		expect((await theCallNow())?.spamReason).toBeNull();
	});

	const theCallNow = async () =>
		(await h.db.select().from(calls)).find((c) => c.provider !== "test");
});
