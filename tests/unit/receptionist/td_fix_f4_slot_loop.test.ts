// td-fix F-4 (test day 2026-11-30, call 4da95d10): asked for Saturday, the model called
// find_appointment_slots about ten times in one turn; the tool's `speak` was said by code on
// every call, so the caller heard "The next openings are ..." about ten times, then "Let me have
// someone from the team follow up". Frozen expectations for the turn loop:
// - a sentence a tool's words already said in this turn is not said again in it;
// - an identical tool call (same name, same arguments) repeated in one turn is capped: it runs
//   at most twice (once is the intended shape), and its words are heard once.
// Controls: one search followed by the model's own answer is unchanged; the safety-script
// repeat rule (said_again_safety.test.ts) is not touched here.
import { afterEach, describe, expect, test } from "vitest";
import { type ScriptedStep, say } from "../../../src/adapters/llm/scripted.js";
import { SCHEDULING_CONFIG } from "../../integration/services/support.js";
import {
	auditOf,
	collect,
	type Harness,
	openSession,
	said,
	tools,
} from "./support.js";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

const SATURDAY = "2030-01-12";
const OPENINGS = /^The next openings? (?:is|are) /;

const search = (id: string, args: Record<string, unknown>) =>
	tools({ id, name: "find_appointment_slots", args });

async function turn(steps: ScriptedStep[]) {
	h = await openSession({ config: SCHEDULING_CONFIG, steps });
	await collect(h.session.greet());
	const events = await collect(
		h.session.handleInput({
			kind: "speech",
			text: "Can someone come out on Saturday?",
		}),
	);
	return said(events);
}

async function slotSearchesRun(harness: Harness): Promise<number> {
	return (await auditOf(harness.db)).filter(
		(a) =>
			a.action === "tool_executed" &&
			(a.data as { tool_name?: unknown }).tool_name ===
				"find_appointment_slots",
	).length;
}

function repeated(lines: string[]): string[] {
	const seen = new Set<string>();
	const twice = new Set<string>();
	for (const line of lines) {
		if (seen.has(line)) twice.add(line);
		seen.add(line);
	}
	return [...twice];
}

describe("F-4: the slot search does not loop and is heard once per turn", () => {
	test("the same search six times in one turn: run at most twice, heard once", async () => {
		const same = { from_date: SATURDAY, to_date: SATURDAY };
		const lines = await turn([
			search("f1", same),
			search("f2", same),
			search("f3", same),
			search("f4", same),
			search("f5", same),
			search("f6", same),
			{ events: say("Which of those suits you?") },
		]);
		expect(await slotSearchesRun(h as Harness)).toBeLessThanOrEqual(2);
		expect(repeated(lines), JSON.stringify(lines)).toEqual([]);
	});

	test("different arguments, same openings: the openings sentence is heard once", async () => {
		// From now and from today give the same openings, so the same sentence.
		const lines = await turn([
			search("f1", {}),
			search("f2", { from_date: "2030-01-07" }),
			{ events: say("Which of those suits you?") },
		]);
		const openings = lines.filter((line) => OPENINGS.test(line));
		expect(openings, JSON.stringify(lines)).toHaveLength(1);
		expect(repeated(lines), JSON.stringify(lines)).toEqual([]);
	});

	test("a Saturday search and then a plain search: no sentence twice in the turn", async () => {
		const lines = await turn([
			search("f1", { from_date: SATURDAY, to_date: SATURDAY }),
			search("f2", { from_date: SATURDAY }),
			search("f3", {}),
			{ events: say("Which of those suits you?") },
		]);
		expect(repeated(lines), JSON.stringify(lines)).toEqual([]);
		expect(lines).not.toContain(
			"Let me have someone from the team follow up with you on that.",
		);
	});
});

describe("F-4 controls", () => {
	test("one search, then the model's answer: both heard, search run once", async () => {
		const lines = await turn([
			search("f1", {}),
			{ events: say("Which of those suits you?") },
		]);
		expect(lines.filter((line) => OPENINGS.test(line))).toHaveLength(1);
		expect(lines.at(-1)).toBe("Which of those suits you?");
		expect(await slotSearchesRun(h as Harness)).toBe(1);
	});
});
