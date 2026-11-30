// td-fix round 2, F-4 (independent review 2026-11-30, MINOR 3): the per-turn cap on identical
// tool calls is 2 (round 1's frozen contract: "it runs at most twice"). Only the upper side was
// pinned, so mutant M8 (cap 1) survived. Frozen here: a second identical call in one turn still
// runs (within the cap of 2) and is not refused as repeated_call; a third is refused.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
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

const ARGS = { from_date: "2030-01-10", to_date: "2030-01-10" };
const search = (id: string) =>
	tools({ id, name: "find_appointment_slots", args: ARGS });

async function slotSearchesRun(harness: Harness): Promise<number> {
	return (await auditOf(harness.db)).filter(
		(a) =>
			a.action === "tool_executed" &&
			(a.data as { tool_name?: unknown }).tool_name ===
				"find_appointment_slots",
	).length;
}

async function turnWith(count: number): Promise<string[]> {
	const steps = [
		...Array.from({ length: count }, (_v, i) => search(`f${i + 1}`)),
		{ events: say("Which of those suits you?") },
	];
	h = await openSession({ config: SCHEDULING_CONFIG, steps });
	await collect(h.session.greet());
	return said(
		await collect(
			h.session.handleInput({
				kind: "speech",
				text: "Can someone come out on Thursday?",
			}),
		),
	);
}

describe("F-4 r2: the identical-call cap is two, not one", () => {
	test("a second identical call in one turn runs (kills M8)", async () => {
		const lines = await turnWith(2);
		expect(await slotSearchesRun(h as Harness)).toBe(2);
		expect(lines.at(-1)).toBe("Which of those suits you?");
	});

	test("a third identical call in one turn does not run", async () => {
		await turnWith(3);
		expect(await slotSearchesRun(h as Harness)).toBe(2);
	});
});
