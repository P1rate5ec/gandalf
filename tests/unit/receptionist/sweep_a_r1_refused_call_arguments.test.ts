// Sweep A, fix round 1, ruling G2 (review finding SAR-2, Low; the implementer's decision (e)).
// A tool call whose name is not a string is refused without its arguments being read, but
// `toolCallOf` (src/receptionist/model_tool_call.ts) keeps the raw `arguments` in the call the
// history records; a Proxy or a function there makes the next `history.snapshot()` (a
// structuredClone) throw, and plain caller-like text there goes back to the model. Ruling: for
// such a call the turn does not throw, the next round is spoken, and the history's tool call
// holds `arguments: {}` (exactly an empty plain object) and nothing of the given arguments. A
// call with a KNOWN string name keeps its arguments as today (a pin; hostile arguments on a
// known name stay a registered limit and are not tested here).
import { afterEach, describe, expect, test } from "vitest";
import type { LlmEvent } from "../../../src/adapters/llm/port.js";
import { type ScriptedStep, say } from "../../../src/adapters/llm/scripted.js";
import {
	CARRIED,
	hostileCases,
	resetTouched,
	touched,
	trapped,
} from "../../support/sweep_a_hostile_names.js";
import { CA, DETAILS } from "./one_pending_support.js";
import { collect, type Harness, openSession } from "./support.js";
import {
	ANSWER,
	auditText,
	carries,
	entriesFor,
	snapshotOf,
	speak,
} from "./sweep_a_r1_support.js";

const HOSTILE_ID = "toolu_args";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

const NAMES = hostileCases(["a number", "a Proxy whose every trap throws"]);

const ARGUMENTS: { args: string; make: () => unknown }[] = [
	{ args: "a trapped Proxy", make: () => trapped({ note: CARRIED }) },
	{ args: "a function", make: () => () => CARRIED },
	{
		args: "an object holding caller-like text",
		make: () => ({ full_name: "Ana Lima", note: CARRIED }),
	},
];

const MATRIX = NAMES.flatMap(({ label, make }) =>
	ARGUMENTS.map((a) => ({ name: label, makeName: make, ...a })),
);

function call(name: unknown, args: unknown, id = HOSTILE_ID): LlmEvent {
	return {
		type: "tool_call",
		id,
		name: name as string,
		arguments: args,
	};
}

/** The history's recorded tool call with HOSTILE_ID, checked to be exactly an empty plain object. */
function recordedArguments(harness: Harness) {
	const snap = snapshotOf(harness);
	if (!("messages" in snap)) return { snapshot: snap.snapshot };
	const { calls } = entriesFor(snap.messages, HOSTILE_ID);
	const args = calls.map((c) => c.arguments);
	const plainEmpty = args.map(
		(a) =>
			typeof a === "object" &&
			a !== null &&
			Object.getPrototypeOf(a) === Object.prototype &&
			Reflect.ownKeys(a).length === 0,
	);
	return {
		snapshot: "ok",
		args,
		plainEmpty,
		carried: carries(snap.text) || snap.text.includes("Ana Lima"),
	};
}

describe("G2: a call whose name is not a string, alone in the round, records empty arguments", () => {
	const steps = (name: unknown, args: unknown): ScriptedStep[] => [
		{ events: [call(name, args)] },
		{ events: say(ANSWER) },
	];

	// Plain caller-like text does not make the turn throw today; its red test is the next one
	// (the history keeps it), which also requires snapshot() to work.
	test.each(
		MATRIX.filter((c) => c.args !== "an object holding caller-like text"),
	)(
		"name $name, arguments $args: the turn does not throw and the next round is spoken",
		async ({ makeName, make }) => {
			resetTouched();
			h = await openSession({ steps: steps(makeName(), make()) });
			await collect(h.session.greet());
			expect(await speak(h, "Can you help me?")).toEqual({
				threw: false,
				said: ANSWER,
			});
			expect(h.scripted.requests).toHaveLength(2);
			expect(touched).toEqual([]);
		},
	);

	test.each(MATRIX)(
		"name $name, arguments $args: the history's tool call holds arguments {} and nothing of the given arguments",
		async ({ makeName, make }) => {
			resetTouched();
			h = await openSession({ steps: steps(makeName(), make()) });
			await collect(h.session.greet());
			await speak(h, "Can you help me?");
			expect(recordedArguments(h)).toEqual({
				snapshot: "ok",
				args: [{}],
				plainEmpty: [true],
				carried: false,
			});
			// What the model was sent in the next round holds nothing of them either.
			const sent = JSON.stringify(h.scripted.requests[1]?.messages ?? null);
			expect(sent).not.toContain(CARRIED);
			expect(carries(await auditText(h))).toBe(false);
		},
	);
});

describe("G2: a call whose name is not a string, refused by the loop (one proposal per turn), records empty arguments", () => {
	const steps = (args: unknown): ScriptedStep[] => [
		{
			events: [
				{
					type: "tool_call",
					id: "toolu_save",
					name: "save_caller_details",
					arguments: DETAILS,
				},
				call(42, args),
			],
		},
	];

	test.each(ARGUMENTS)(
		"name a number, arguments $args: the turn does not throw; the history's tool call holds arguments {}",
		async ({ make }) => {
			resetTouched();
			h = await openSession({ config: CA, steps: steps(make()) });
			await collect(h.session.greet());
			const outcome = await speak(h, "I'm Ana Lima, 416 555 0101.");
			expect(outcome).toMatchObject({ threw: false });
			const snap = snapshotOf(h);
			expect(snap.snapshot).toBe("ok");
			const args =
				"messages" in snap
					? entriesFor(snap.messages, HOSTILE_ID).calls.map((c) => c.arguments)
					: [];
			expect(args).toEqual([{}]);
			expect("text" in snap && snap.text.includes(CARRIED)).toBe(false);
		},
	);
});

describe("G2 pin: a call with a known string name keeps its arguments", () => {
	test("PIN get_business_info with { topic: hours }: the history's tool call holds exactly those arguments", async () => {
		h = await openSession({
			steps: [
				{ events: [call("get_business_info", { topic: "hours" })] },
				{ events: say(ANSWER) },
			],
		});
		await collect(h.session.greet());
		expect(await speak(h, "What are your hours?")).toMatchObject({
			threw: false,
		});
		const sent = h.scripted.requests[1]?.messages ?? [];
		expect(entriesFor(sent, HOSTILE_ID).calls.map((c) => c.arguments)).toEqual([
			{ topic: "hours" },
		]);
	});
});
