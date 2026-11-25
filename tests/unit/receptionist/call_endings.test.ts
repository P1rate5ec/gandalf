// L-16, L-17, L-18, L-20: how a call ends or is handed to a person, decided by code.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { calls, tasks } from "../../../src/db/schema.js";
import {
	actions,
	auditOf,
	collect,
	type Harness,
	openSession,
	said,
	tools,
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
const taskRows = () => h.db.select().from(tasks);
const endCall = (reason: string, words?: string) =>
	tools({
		id: "t1",
		name: "end_call",
		args: { reason },
		...(words === undefined ? {} : { speak: words }),
	});

describe("L-17: the goodbye is code's", () => {
	test("a goodbye sent with end_call is never dead air: code says one, then hangs up", async () => {
		await greeted({ steps: [endCall("conversation_complete", "Goodbye!")] });
		const events = await speak("That's everything, thanks.");
		expect(said(events)).toEqual([
			"Thanks for calling.",
			"Take care, goodbye.",
		]);
		expect(actions(events)).toEqual(["hangup"]);
	});

	test("an abusive caller is let go without thanks", async () => {
		await greeted({ steps: [endCall("abusive")] });
		expect(said(await speak("You are useless, you lot."))).toEqual([
			"I'm going to end the call here.",
			"Goodbye.",
		]);
	});
});

describe("L-20: no call back is promised before a number exists", () => {
	const callback = tools({
		id: "t1",
		name: "request_callback",
		args: { reason: "a deck" },
	});

	test("with the number withheld, the number is asked for and nothing is promised", async () => {
		await greeted({ from: null, steps: [callback, { events: say("") }] });
		const words = said(await speak("Can somebody call me back?")).join(" ");
		expect(words).toBe(
			"I've left a note for the team. What's the best number to reach you on?",
		);
		expect((await taskRows()).map((t) => t.kind)).toEqual(["callback"]);
	});

	test("with a caller ID it is promised as before", async () => {
		await greeted({ steps: [callback, { events: say("") }] });
		expect(said(await speak("Can somebody call me back?")).join(" ")).toContain(
			"I've asked the team to call you back.",
		);
	});

	test("a message taken with the number withheld promises no follow-up", async () => {
		await greeted({
			from: null,
			steps: [
				tools({
					id: "t1",
					name: "record_request",
					args: {
						kind: "job_status_question",
						urgency: "normal",
						reference: "none",
						summary: "When does the crew come",
					},
				}),
				{ events: say("What number can we reach you on?") },
			],
		});
		expect(said(await speak("When is the crew coming?")).join(" ")).toBe(
			"I've passed your question to the team. What number can we reach you on?",
		);
	});
});

describe("what a tool has just told the caller is not said again", () => {
	const callback = tools({
		id: "t1",
		name: "request_callback",
		args: { reason: "a deck" },
	});
	const LINE = "I've asked the team to call you back.";
	const heard = async (reply: string) => {
		await greeted({ steps: [callback, { events: say(reply) }] });
		return said(await speak("Can somebody call me back?"));
	};

	test.each([
		"I've asked the team to call you back.",
		"I\u2019ve asked the team to call you back!",
		"I've asked the team to call you back as soon as possible.",
		"I've asked the team to call you back shortly.",
	])("the model's %j adds nothing", async (reply) => {
		expect(await heard(reply)).toEqual([LINE]);
		expect((await auditOf(h.db)).map((a) => a.action)).toContain(
			"repeated_tool_words_dropped",
		);
	});

	test("the rest of the reply is said", async () => {
		expect(
			await heard(
				"I've asked the team to call you back as soon as possible. Is there anything else?",
			),
		).toEqual([LINE, "Is there anything else?"]);
	});

	test.each([
		// A sentence that says anything more is said whole: safety words are never lost.
		"I've asked the team to call you back, so please leave the house now.",
		"If anyone is in danger, please hang up and call your local emergency number now.",
		"The team will call you back.",
		// A question is never dropped: the caller may be waiting for one.
		"I've asked the team to call you back?",
	])("the model's %j is said", async (reply) => {
		expect(await heard(reply)).toEqual([LINE, reply]);
	});

	test("in a later turn it may be said", async () => {
		await greeted({
			steps: [callback, { events: say("") }, { events: say(LINE) }],
		});
		await speak("Can somebody call me back?");
		expect(said(await speak("Are they going to ring me?"))).toEqual([LINE]);
	});
});

describe("L-16: another language goes to a person", () => {
	test("asked for by name: a callback task, an English line, no model", async () => {
		await greeted();
		const events = await speak("Hello, do you speak Spanish?");
		expect(said(events)).toEqual([
			"I'm sorry, I only speak English.",
			"I've asked the team to call you back.",
		]);
		expect(h.scripted.requests).toHaveLength(0);
		const [task] = await taskRows();
		expect(task?.kind).toBe("callback");
		expect(task?.body).toContain("asked for Spanish");
	});

	test("spoken but not named: the task does not guess the language", async () => {
		await greeted();
		await speak("Necesito arreglar el techo de mi casa por favor");
		const [task] = await taskRows();
		expect(task?.body).not.toMatch(/spanish/i);
		expect(task?.body).toContain("which language is not known");
	});

	test("with the number withheld it asks for the keys, promises nothing, and takes the number", async () => {
		await greeted({
			from: null,
			config: { locale: { default_country: "CA" } },
		});
		const first = await speak("我需要修理屋顶");
		expect(said(first).join(" ")).toBe(
			"I'm sorry, I only speak English. Please key in your phone number, then press pound.",
		);
		expect(actions(first)).toEqual(["collect_dtmf"]);
		const second = await collect(
			h.session.handleInput({ kind: "dtmf", digits: "4165550123#" }),
		);
		expect(said(second)).toEqual([
			"Thank you.",
			"The team will call you back.",
			"Goodbye.",
		]);
		expect(actions(second)).toEqual(["hangup"]);
		expect(h.scripted.requests).toHaveLength(0);
	});

	test("English after it is an ordinary call; another language again closes politely", async () => {
		await greeted({ steps: [{ events: say("Sure, where is the deck?") }] });
		await speak("Do you speak French?");
		expect(said(await speak("Okay, English then. I need a deck."))).toEqual([
			"Sure, where is the deck?",
		]);
		const last = await speak("Bonjour, je voudrais une cuisine pour ma maison");
		expect(actions(last)).toEqual(["hangup"]);
		expect(await taskRows()).toHaveLength(1);
	});

	test("a danger said in it still gets the emergency script first", async () => {
		await greeted();
		const words = said(
			await speak("Do you speak Spanish? There is a gas leak"),
		);
		expect(words.join(" ")).toContain(h.config.emergency.script_text);
	});

	test("a configured language is left to the model", async () => {
		await greeted({
			config: { locale: { languages: ["en", "es"] } },
			steps: [{ events: say("Claro.") }],
		});
		expect(said(await speak("¿Habla español?"))).toEqual(["Claro."]);
	});
});

describe("L-18: a wrong number is recorded and asks nothing of the owner", () => {
	test("the caller says so and hangs up: no task, an audit, a word in the summary", async () => {
		await greeted({ steps: [{ events: say("No problem.") }] });
		await speak("Oh sorry, I have the wrong number");
		await h.session.end("caller_hangup");
		expect(await taskRows()).toEqual([]);
		expect((await auditOf(h.db)).map((a) => a.action)).toContain(
			"not_an_inquiry",
		);
		const [row] = await h.db.select().from(calls);
		expect(row?.summary).toContain("Wrong number.");
	});

	test.each([
		["wrong_number", "Wrong number."],
		["spam", "Sales or spam call."],
	])("ended by the model as %s: the same", async (reason, words) => {
		await greeted({ steps: [endCall(reason)] });
		await speak("Is this Maria's pizza place on Queen street?");
		await h.session.end("caller_hangup");
		expect(await taskRows()).toEqual([]);
		const [row] = await h.db.select().from(calls);
		expect(row?.summary).toContain(words);
	});

	test("words after the model's goodbye undo its label", async () => {
		await greeted({ steps: [endCall("spam")] });
		await speak("Hi I am calling about the windows");
		await speak("Wait, I need a new roof");
		await h.session.end("caller_hangup");
		expect((await taskRows()).map((t) => t.kind)).toEqual([
			"review_unverified",
		]);
	});

	test("the model's word is not enough once the caller asked for anything that was recorded, was urgent, or talked on", async () => {
		await greeted({
			steps: [
				{ events: say("Tell me more.") },
				{ events: say("And where?") },
				{ events: say("And when?") },
				{ events: say("Right.") },
				endCall("spam"),
			],
		});
		for (const text of [
			"I need a new roof on my house",
			"It leaks over the back bedroom",
			"The address is twelve Queen street",
			"Some time in the next month",
			"Okay then thanks very much",
		])
			await speak(text);
		await h.session.end("caller_hangup");
		expect((await taskRows()).map((t) => t.kind)).toEqual([
			"review_unverified",
		]);
	});
});
