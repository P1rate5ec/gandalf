// Sweep A, item SA-5 (coordinator ruling 2026-11-17, from the SA-1 finding). A tool name that is
// not a string can reach the dialogue loop by a route other than the real adapter (here a fake
// adapter port, the scripted model, returns one). Today `refuseCall` coerces it with
// `String(call.name)` (src/receptionist/dialogue_loop.ts), the registry does the same (SA-1),
// and the raw value is stored in the model's history (`addAssistant`'s tool calls and
// `history.addTool`), where the next `snapshot()` (a structuredClone) can throw on it.
// Ruling: nothing in the loop throws on it and no getter, conversion or trap of it runs; the call
// is refused as an unknown tool through the registry path of SA-1 and the turn continues as it
// does for an unknown string name today; and what the history holds as that tool call's name is
// the fixed placeholder string "invalid_tool_name" (in the tool result and in the assistant
// message's tool call), which contains nothing from the value.
import { afterEach, describe, expect, test } from "vitest";
import type { LlmEvent, LlmMessage } from "../../../src/adapters/llm/port.js";
import { type ScriptedStep, say } from "../../../src/adapters/llm/scripted.js";
import { LINES } from "../../../src/receptionist/lines.js";
import {
	CARRIED,
	hostileCases,
	resetTouched,
	touched,
} from "../../support/sweep_a_hostile_names.js";
import { coreOf } from "./confirmation_flow_support.js";
import { audits, CA, DETAILS } from "./one_pending_support.js";
import { collect, type Harness, openSession, said } from "./support.js";

/** The placeholder the ruling names for a tool call whose name is not a string. */
const PLACEHOLDER = "invalid_tool_name";
const ANSWER = "Sorry about that. How can I help?";
const HOSTILE_ID = "toolu_hostile";

const CASES = hostileCases([
	"an object whose conversions all throw",
	"a Proxy whose every trap throws",
	"a Proxy of a function whose every trap throws",
	"a symbol carrying caller text",
	"a number",
]);

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

/** A tool call event carrying `name` as given (the port's type says string; the value is not). */
function hostileCall(name: unknown): LlmEvent {
	return {
		type: "tool_call",
		id: HOSTILE_ID,
		name: name as string,
		arguments: {},
	};
}

/** Runs the caller's words; a rejection is returned as data, never thrown at the test. */
async function speak(harness: Harness, text: string) {
	return collect(harness.session.handleInput({ kind: "speech", text })).then(
		(events) => ({ threw: false as const, said: said(events).join(" ") }),
		(error: unknown) => ({
			threw: true as const,
			error_class:
				error instanceof Error ? error.constructor.name : typeof error,
		}),
	);
}

/** A name shown without touching the value: a string as is, anything else by its type word. */
const shown = (name: unknown): string =>
	typeof name === "string" ? name : `<${typeof name}>`;

/** The names the history holds for the hostile tool call, read without touching the value. */
function historyNames(harness: Harness) {
	let messages: LlmMessage[];
	try {
		messages = coreOf(harness).history.snapshot();
	} catch (error) {
		return {
			snapshot: `threw ${error instanceof Error ? error.constructor.name : typeof error}`,
		};
	}
	const assistant = messages.flatMap((m) =>
		m.role === "assistant"
			? m.tool_calls
					.filter((c) => c.id === HOSTILE_ID)
					.map((c) => shown(c.name))
			: [],
	);
	const tool = messages.flatMap((m) =>
		m.role === "tool" && m.tool_call_id === HOSTILE_ID ? [shown(m.name)] : [],
	);
	return { snapshot: "ok", assistant, tool, text: JSON.stringify(messages) };
}

describe("SA-5: an unknown tool call whose name is not a string, alone in the round", () => {
	const steps = (name: unknown): ScriptedStep[] => [
		{ events: [hostileCall(name)] },
		{ events: say(ANSWER) },
	];

	test("PIN control: an unknown string name today is refused and the model's next round is spoken", async () => {
		h = await openSession({ steps: steps("made_up_tool") });
		await collect(h.session.greet());
		expect(await speak(h, "Can you help me?")).toEqual({
			threw: false,
			said: ANSWER,
		});
		expect(h.scripted.requests).toHaveLength(2);
	});

	test.each(CASES)(
		"$label: the turn does not throw; the call continues as for an unknown string name",
		async ({ make }) => {
			resetTouched();
			h = await openSession({ steps: steps(make()) });
			await collect(h.session.greet());
			expect(await speak(h, "Can you help me?")).toEqual({
				threw: false,
				said: ANSWER,
			});
			expect(h.scripted.requests).toHaveLength(2);
			expect(coreOf(h).mode).toBe("normal");
		},
	);

	test.each(CASES)(
		"$label: no trap or conversion runs; the registry's tool_unknown row names the type only",
		async ({ make, name_type }) => {
			resetTouched();
			h = await openSession({ steps: steps(make()) });
			await collect(h.session.greet());
			await speak(h, "Can you help me?");
			expect(touched).toEqual([]);
			expect((await audits(h, "tool_unknown")).map((a) => a.data)).toEqual([
				{ attempted_name_length: 0, name_type, scope: "public" },
			]);
		},
	);

	test.each(CASES)(
		`$label: the history holds "${PLACEHOLDER}" for that tool call, and nothing from the value`,
		async ({ make }) => {
			resetTouched();
			h = await openSession({ steps: steps(make()) });
			await collect(h.session.greet());
			await speak(h, "Can you help me?");
			const names = historyNames(h);
			expect(names).toMatchObject({
				snapshot: "ok",
				assistant: [PLACEHOLDER],
				tool: [PLACEHOLDER],
			});
			expect(names.text).not.toContain(CARRIED);
			expect(names.text).not.toContain("4165550123");
		},
	);
});

describe("SA-5: a call refused by the loop itself (refuseCall: one proposal per turn)", () => {
	const steps = (name: unknown): ScriptedStep[] => [
		{
			events: [
				{
					type: "tool_call",
					id: "toolu_save",
					name: "save_caller_details",
					arguments: DETAILS,
				},
				hostileCall(name),
			],
		},
	];

	test.each(CASES)(
		"$label: the turn does not throw and ends on the read-back; no trap or conversion runs",
		async ({ make }) => {
			resetTouched();
			h = await openSession({ config: CA, steps: steps(make()) });
			await collect(h.session.greet());
			const outcome = await speak(h, "I'm Ana Lima, 416 555 0101.");
			expect(outcome).toMatchObject({ threw: false });
			const heard = outcome.threw === false ? outcome.said : "";
			expect(heard.endsWith("Is that right?")).toBe(true);
			expect(heard).not.toContain(LINES.llm_fallback_apology);
			expect(touched).toEqual([]);
		},
	);

	test.each(CASES)(
		`$label: the refusal is audited without the value, and the history holds "${PLACEHOLDER}"`,
		async ({ make }) => {
			resetTouched();
			h = await openSession({ config: CA, steps: steps(make()) });
			await collect(h.session.greet());
			await speak(h, "I'm Ana Lima, 416 555 0101.");
			const refused = await audits(h, "tool_call_refused");
			expect(refused).toHaveLength(1);
			expect(refused[0]?.data).toMatchObject({ code: "one_proposal_per_turn" });
			expect(refused[0]?.data).not.toHaveProperty("tool_name");
			expect(JSON.stringify(refused)).not.toContain(CARRIED);
			const names = historyNames(h);
			expect(names).toMatchObject({
				snapshot: "ok",
				assistant: [PLACEHOLDER],
				tool: [PLACEHOLDER],
			});
			expect(names.text).not.toContain(CARRIED);
		},
	);
});
