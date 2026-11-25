// L-1 (security review of the fixe lane, 2026-11-25). What a tool said is not said again, and "right
// away" added to it counts as the same. "Please leave the building right away." after a script's
// "Please leave the building." is then dropped, and the urgency with it. A sentence that tells the
// caller what to do for safety is spoken whole, however often; the call-back sentence still is not.
import { afterEach, describe, expect, test } from "vitest";
import type { LlmEvent } from "../../../src/adapters/llm/port.js";
import { say } from "../../../src/adapters/llm/scripted.js";
import { collect, type Harness, openSession, said, tools } from "./support.js";

let h: Harness;
afterEach(async () => {
	await h.close();
});

/** What the caller hears when `tool` speaks and the model then says `reply`. */
async function heard(
	tool: LlmEvent[],
	reply: string,
	config: unknown,
): Promise<string[]> {
	h = await openSession({
		config,
		steps: [{ events: tool }, { events: say(reply) }],
	});
	await collect(h.session.greet());
	return said(
		await collect(
			h.session.handleInput({ kind: "speech", text: "What should I do now?" }),
		),
	);
}

const stepOf = (name: string, args: Record<string, unknown>): LlmEvent[] => {
	const step = tools({ id: "t1", name, args });
	if (!("events" in step) || step.events === undefined)
		throw new Error("a tool step holds events");
	return [...step.events];
};

const URGENT = stepOf("report_urgent_situation", { summary: "a smell of gas" });
const TOPIC = stepOf("get_business_info", { topic: "gas_smell" });
const SOURCES: [string, LlmEvent[], (text: string) => unknown][] = [
	[
		"the owner's safety script",
		URGENT,
		(text) => ({ emergency: { script_text: text } }),
	],
	[
		"an approved answer",
		TOPIC,
		(text) => ({ topics: { gas_smell: { answer: text } } }),
	],
];

const LEAVE = "Please leave the building.";
const MORE = [
	"Please leave the building right away.",
	"Please leave the building right away!",
	"Please leave the building as soon as possible.",
	"Please leave the building soon.",
	"Please leave the building shortly.",
];
const REPEATED = [
	"Please leave the building.",
	"Please leave the building now.",
	"Leave the house right away.",
	"If anyone is in danger, please hang up and call your local emergency number now.",
	"Call 911 right away.",
	"Stay away from the wires.",
	"Do not light anything.",
	"Turn off the gas right away.",
];

/** The sentence a tool said that `reply` is a repeat of. */
const bare = (reply: string) => reply.replace(/ right away(?=\.)/, "");

describe("L-1: a safety instruction is spoken whole, even after a tool said it", () => {
	for (const [name, tool, config] of SOURCES) {
		test.each(MORE)(
			`${name} said it; the model's %j is heard`,
			async (reply) => {
				expect(await heard(tool, reply, config(LEAVE))).toEqual([LEAVE, reply]);
			},
		);

		test.each(REPEATED)(
			`${name} said it or nearly; the model's %j is heard`,
			async (reply) => {
				expect(await heard(tool, reply, config(bare(reply)))).toEqual([
					bare(reply),
					reply,
				]);
			},
		);
	}
});

describe("L-1, what must go on working: the call-back sentence is not said twice", () => {
	const callback = stepOf("request_callback", { reason: "a deck" });
	const LINE = "I've asked the team to call you back.";

	test.each([
		LINE,
		"I've asked the team to call you back as soon as possible.",
		"I've asked the team to call you back as soon as they can.",
		"I've asked the team to call you back soon.",
		"I've asked the team to call you back right away.",
	])("the model's %j adds nothing", async (reply) => {
		expect(await heard(callback, reply, {})).toEqual([LINE]);
	});
});
