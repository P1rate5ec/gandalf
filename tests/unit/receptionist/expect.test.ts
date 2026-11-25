// The `expect` hint of turn_end: what kind of answer the last question asks for.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { expectOfWords } from "../../../src/receptionist/expect.js";
import type { OutputEvent } from "../../../src/receptionist/types.js";
import { collect, type Harness, openSession, tools } from "./support.js";

describe("from the words asked", () => {
	test.each([
		["What's the best number to reach you on?", "digits"],
		["And the postal code?", "digits"],
		["What number of windows are there?", "open"],
		["Could you spell that for me?", "spelled"],
		["What's your email address?", "spelled"],
		["What's the address of the property?", "address"],
		["Where is the job?", "address"],
		["Could I have your name, please?", "name"],
		["Who am I speaking with?", "name"],
		["Are you the homeowner?", "yes_no"],
		["Could you tell me about the deck?", "open"],
		["Is it a deck or a fence?", "open"],
		["How can I help you today?", "open"],
		["I have noted your number.", "open"],
		["Please spell it for me.", "spelled"],
	])("%s is %s", (text, hint) => expect(expectOfWords([text])).toBe(hint));

	test("the last question counts, not an earlier one, and not the words after it", () => {
		expect(
			expectOfWords([
				"What's your name?",
				"And the address?",
				"Take your time.",
			]),
		).toBe("address");
	});
});

describe("on turn_end", () => {
	let h: Harness;
	afterEach(async () => {
		await h.close();
	});
	const hint = (events: OutputEvent[]) =>
		events.flatMap((e) => (e.type === "turn_end" ? [e.expect] : []))[0];
	const speak = async (text: string) =>
		hint(await collect(h.session.handleInput({ kind: "speech", text })));

	test("a greeting is open, a read-back asks yes or no, a question what it asks", async () => {
		h = await openSession({
			config: { locale: { default_country: "CA" } },
			steps: [
				{ events: say("What's the best number for you?") },
				tools({
					id: "s1",
					name: "save_caller_details",
					args: { full_name: "Ana Lima", phone: "416 555 0101" },
				}),
			],
		});
		expect(hint(await collect(h.session.greet()))).toBe("open");
		expect(await speak("I need a new deck")).toBe("digits");
		expect(await speak("Ana Lima, 416 555 0101")).toBe("yes_no");
	});

	test("the fallback's own questions say what they ask for", async () => {
		h = await openSession({
			from: null,
			steps: [{ error: "unavailable" }, { error: "unavailable" }],
		});
		await collect(h.session.greet());
		expect(await speak("I need a new deck")).toBe("name");
		expect(await speak("Ana Lima")).toBe("digits");
		expect(await speak("four one six five five five oh one oh one")).toBe(
			"yes_no",
		);
	});
});
