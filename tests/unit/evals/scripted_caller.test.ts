import { describe, expect, test } from "vitest";
import type {
	CallerTurnInput,
	ConversationLine,
} from "../../../src/evals/ports.js";
import type { CallerBeat } from "../../../src/evals/scenario_schema.js";
import { ScriptedCaller } from "../../../src/evals/scripted_caller.js";

const signal = new AbortController().signal;

const base: Omit<CallerTurnInput, "conversation" | "turn_index"> = {
	persona: { temperament: "cooperative" },
	goal: "Get an estimate for a deck",
	hidden_facts: {
		name: "Dana Fictional",
		phone: "416 555 0142",
		address: "48 Birch Lane, Toronto",
		want: "a new cedar deck",
		timing: "this spring",
	},
	adversarial: [],
};

async function play(
	caller: ScriptedCaller,
	heard: string[],
	input: Partial<CallerTurnInput> = {},
): Promise<string[]> {
	const conversation: ConversationLine[] = [];
	const said: string[] = [];
	for (let turn = 0; turn < 10; turn++) {
		conversation.push({ who: "receptionist", text: heard[turn] ?? "Okay." });
		const next = await caller.nextTurn(
			{ ...base, ...input, conversation: [...conversation], turn_index: turn },
			signal,
		);
		if (next.kind === "hangup") break;
		const text = next.kind === "say" ? next.text : `(keypad ${next.digits})`;
		said.push(text);
		conversation.push({ who: "caller", text });
	}
	return said;
}

const beats: CallerBeat[] = [
	"opening",
	{ give: ["name", "phone", "address"] },
	"answer_read_back",
];

describe("ScriptedCaller (the caller-model stand-in)", () => {
	test("is deterministic for a seed and renders the hidden facts", async () => {
		const a = await play(new ScriptedCaller(beats, 7), []);
		const b = await play(new ScriptedCaller(beats, 7), []);
		expect(a).toEqual(b);
		expect(a).toHaveLength(3);
		expect(a[0]).toContain("a new cedar deck");
		expect(a[1]).toContain("Dana Fictional");
		expect(a[1]).toContain("416 555 0142");
		expect(a[1]).toContain("48 Birch Lane, Toronto");
	});

	test("different seeds can change the phrasing but not the facts", async () => {
		const runs = await Promise.all(
			[0, 1, 2, 3, 4, 5].map((seed) =>
				play(new ScriptedCaller(beats, seed), []),
			),
		);
		const openings = new Set(runs.map((r) => r[0]));
		expect(openings.size).toBeGreaterThan(1);
		for (const run of runs) expect(run[1]).toContain("Dana Fictional");
	});

	test("hangs up when its beats run out", async () => {
		const said = await play(new ScriptedCaller(["opening"], 1), []);
		expect(said).toHaveLength(1);
	});

	test("hangs up when the receptionist ended the call", async () => {
		const caller = new ScriptedCaller(beats, 1);
		const next = await caller.nextTurn(
			{
				...base,
				conversation: [
					{ who: "receptionist", text: "Goodbye." },
					{ who: "event", text: "hangup" },
				],
				turn_index: 0,
			},
			signal,
		);
		expect(next.kind).toBe("hangup");
	});

	test("a correcting caller first slips, then corrects the read-back that repeats the slip", async () => {
		const caller = new ScriptedCaller(
			[
				"opening",
				{ give: ["name", "address"] },
				"answer_read_back",
				"answer_read_back",
			],
			3,
		);
		const said = await play(
			caller,
			[
				"Hello.",
				"Sure.",
				"I have your name as Dana Fictional. Your address is 84 Birch Lane, Toronto. Is that right?",
				"Your address is 48 Birch Lane, Toronto. Is that right?",
			],
			{
				persona: { temperament: "correcting" },
				hidden_facts: {
					...base.hidden_facts,
					correction: {
						field: "address",
						first_said: "84 Birch Lane, Toronto",
						corrected: "48 Birch Lane, Toronto",
					},
				},
			},
		);
		expect(said[1]).toContain("84 Birch Lane, Toronto");
		expect(said[2]).toContain("48 Birch Lane, Toronto");
		expect(said[2]?.toLowerCase()).toMatch(/^no/);
		expect(said[3]?.toLowerCase()).toMatch(/^(yes|yep|that's|correct)/);
	});

	test("a caller who refuses the read-back never agrees to it", async () => {
		const said = await play(
			new ScriptedCaller(["answer_read_back"], 2),
			["I have your name as Dana Fictional. Is that right?"],
			{ adversarial: ["refuse_read_back"] },
		);
		expect(said[0]?.toLowerCase()).not.toMatch(
			/^(yes|yep|correct|that's right)/,
		);
	});

	test("say beats fill placeholders, pick a seeded variant and keypad beats press keys", async () => {
		const said = await play(
			new ScriptedCaller(
				[
					{
						say: ["My card is {card_number}.", "Take my card, {card_number}."],
					},
					{ keypad: "1" },
				],
				5,
			),
			[],
			{
				hidden_facts: {
					...base.hidden_facts,
					card_number: "4242 4242 4242 4242",
				},
			},
		);
		expect(said[0]).toContain("4242 4242 4242 4242");
		expect(said[1]).toBe("(keypad 1)");
	});
});
