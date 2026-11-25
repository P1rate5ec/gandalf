// The line code says while a silent tool round is being answered.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { parseBusinessConfig } from "../../../src/config/business.js";
import {
	collect,
	type Harness,
	openSession,
	played,
	said,
	toolMessageOf,
	tools,
	turnIdOf,
} from "./support.js";

const VOICE = {
	voice: { acknowledgements: ["One moment.", "Let me check."] },
};
const lookup = (id: string) =>
	tools({ id, name: "get_business_info", args: { topic: "hours" } });

let h: Harness;
afterEach(async () => {
	await h.close();
});
const speak = (text: string) =>
	collect(h.session.handleInput({ kind: "speech", text }));
async function open(options: Parameters<typeof openSession>[0]) {
	h = await openSession({ config: VOICE, ...options });
	await collect(h.session.greet());
}

describe("the fill-in line of a silent tool turn", () => {
	test("said once before the next round, however many rounds follow", async () => {
		await open({
			steps: [
				lookup("t1"),
				lookup("t2"),
				{ events: say("I don't have our hours here.") },
			],
		});
		expect(said(await speak("When are you open?"))).toEqual([
			"One moment.",
			"I don't have our hours here.",
		]);
		// The model is told it was said, and does not repeat it.
		expect(
			JSON.parse(toolMessageOf(h.scripted.requests[1], "get_business_info"))
				.spoken_to_caller_by_system,
		).toBe("One moment.");
	});

	test("varied: never the same line twice in a row", async () => {
		await open({
			steps: [
				lookup("t1"),
				{ events: say("No.") },
				lookup("t2"),
				{ events: say("No.") },
				lookup("t3"),
				{ events: say("No.") },
			],
		});
		const first = [];
		for (const text of ["Are you open?", "And Sunday?", "And Monday?"])
			first.push(said(await speak(text))[0]);
		expect(first).toEqual(["One moment.", "Let me check.", "One moment."]);
	});

	test("with a single approved line, the next silent turn goes without", async () => {
		await open({
			config: { voice: { acknowledgements: ["One moment."] } },
			steps: [
				lookup("t1"),
				{ events: say("No.") },
				lookup("t2"),
				{ events: say("No.") },
				lookup("t3"),
				{ events: say("No.") },
			],
		});
		const counts = [];
		for (const text of ["Are you open?", "And Sunday?", "And Monday?"])
			counts.push(said(await speak(text)).length);
		expect(counts).toEqual([2, 1, 2]);
	});

	test("never before a read-back, nor when a tool already spoke, nor when nothing needs a tool", async () => {
		await open({
			steps: [
				tools({
					id: "t1",
					name: "save_caller_details",
					args: { full_name: "Ana Lima" },
				}),
				{ events: say("What else?") },
				tools({ id: "t2", name: "request_callback", args: { reason: "x" } }),
				{ events: say("Anything else?") },
			],
		});
		const read = await played(h, await speak("My name is Ana Lima"));
		expect(said(read).join(" ")).toMatch(/Is that right\?$/);
		expect(said(read).join(" ")).not.toContain("moment");
		expect(said(await speak("No."))[0]).toBe("What else?");
		expect(said(await speak("Please ring me"))[0]).toBe(
			"I've asked the team to call you back.",
		);
	});

	test("it is no answer: a model that then says nothing is a failed turn", async () => {
		await open({
			steps: [lookup("t1"), { events: [] }, { events: [] }],
		});
		const words = said(await speak("When are you open?"));
		expect(words[0]).toBe("One moment.");
		expect(words[1]).toContain("trouble");
	});

	test("the words heard are matched with it: an interrupted report keeps the prefix", async () => {
		await open({
			steps: [
				lookup("t1"),
				{ events: say("We have no hours listed.") },
				{ events: say("Yes?") },
			],
		});
		const events = await speak("When are you open?");
		const result = await h.session.noteSpoken(turnIdOf(events), {
			text: "One moment. We have",
			was_interrupted: true,
		});
		expect(result.ok).toBe(true);
		await speak("Wait");
		const sent = h.scripted.requests.at(-1)?.messages ?? [];
		expect(JSON.stringify(sent)).toContain("We have [interrupted by caller]");
	});

	test("with a delay, a model that answers in time is not preceded by it", async () => {
		await open({
			config: {
				voice: { ...VOICE.voice, acknowledgement_delay_ms: 5000 },
			},
			steps: [lookup("t1"), { events: say("Nothing listed.") }],
		});
		expect(said(await speak("When are you open?"))).toEqual([
			"Nothing listed.",
		]);
	});

	test("with a delay, a slow model is", async () => {
		await open({
			config: { voice: { ...VOICE.voice, acknowledgement_delay_ms: 20 } },
			llm_timeout_ms: 60_000,
			steps: [
				lookup("t1"),
				{
					delay_ms: 2_000,
					// biome-ignore lint/suspicious/noThenProperty: the scripted step shape is fixed by the adapter
					then: { events: say("Nothing listed.") },
				},
			],
		});
		expect(said(await speak("When are you open?"))).toEqual([
			"One moment.",
			"Nothing listed.",
		]);
	});

	test("the list is checked: words only, short, at most eight", async () => {
		h = await openSession();
		for (const line of [
			"That is $5.",
			"We open at 9.",
			"no period",
			"x".repeat(70),
		])
			expect(() =>
				parseBusinessConfig({ voice: { acknowledgements: [line] } }),
			).toThrow(/voice.acknowledgements/);
		expect(() =>
			parseBusinessConfig({
				voice: { acknowledgements: Array(9).fill("One moment.") },
			}),
		).toThrow();
		expect(parseBusinessConfig({}).voice.acknowledgements).toEqual([]);
	});
});
