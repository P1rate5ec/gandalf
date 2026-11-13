// Wave 2 task 12, fix round 1 (ruling I): one rule for the decisive digit, fail closed. A keypad
// entry is a decisive 1 or 2 only when the entry AS RECEIVED, after trimming ASCII whitespace at
// both ends, is exactly 1 or 2 followed by zero or more # and is not longer than the keypad
// length limit (32). Everything else is "other digits": on the awaited, heard read-back it
// commits and declines nothing, reaches the model as a keypad event and the read-back is
// repeated; at the model-call cap, after the one keypad prompt, it closes the call for the limit.
// (The brain's HTTP schema already refuses letters, spaces and entries over 32 characters; this
// is the session's own rule, so it does not depend on that.)
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { LINES } from "../../../src/receptionist/lines.js";
import {
	awaitedCall,
	contactRows,
	reply,
	SAVED_LINE,
} from "./confirmation_flow_support.js";
import {
	DECISIONS,
	expectAwaited,
	press,
	spiedRegistry,
} from "./keypad_flow_support.js";
import { actionRow, audits, CA } from "./one_pending_support.js";
import { KEYPAD_WORDS, TOOL, userTexts } from "./reask_support.js";
import {
	actions,
	auditActions,
	type Harness,
	played,
	said,
	turnsOf,
} from "./support.js";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

/** Entries that are NOT a decisive 1 or 2 (ruling I's list). */
const NOT_DECISIVE: { name: string; entry: string }[] = [
	{ name: "a1", entry: "a1" },
	{ name: "A1", entry: "A1" },
	{ name: "1*", entry: "1*" },
	{ name: "*1", entry: "*1" },
	{ name: "11", entry: "11" },
	{ name: "12", entry: "12" },
	{ name: "#1", entry: "#1" },
	{ name: "full-width 1", entry: "１" },
	{ name: "1 5", entry: "1 5" },
	{ name: "1 + 31 # + 5 (33 chars)", entry: `1${"#".repeat(31)}5` },
	{ name: "2 + 40 #", entry: `2${"#".repeat(40)}` },
	{
		name: "1 + 32 # (over the limit, only 1 and #)",
		entry: `1${"#".repeat(32)}`,
	},
];

/** Entries that ARE decisive, and the digit they decide. */
const DECISIVE: { name: string; entry: string; digit: "1" | "2" }[] = [
	{ name: "1", entry: "1", digit: "1" },
	{ name: "2", entry: "2", digit: "2" },
	{ name: "1#", entry: "1#", digit: "1" },
	{ name: "2#", entry: "2#", digit: "2" },
	{ name: "1##", entry: "1##", digit: "1" },
	{ name: "space then 1", entry: " 1", digit: "1" },
	{ name: "1 then space", entry: "1 ", digit: "1" },
];

async function expectUntouched(harness: Harness, actionId: string) {
	const row = await actionRow(harness, actionId);
	expect(row.status).toBe("proposed");
	expect(row.result).toBeNull();
	const recorded = await auditActions(harness);
	for (const absent of DECISIONS)
		expect(recorded, absent).not.toContain(absent);
	expect(await contactRows(harness)).toEqual([]);
}

async function expectDecided(
	harness: Harness,
	actionId: string,
	digit: "1" | "2",
) {
	const row = await actionRow(harness, actionId);
	if (digit === "1") {
		expect(row.status).toBe("confirmed");
		expect((await audits(harness, "action_committed"))[0]?.data).toMatchObject({
			confirmed_by: "dtmf",
		});
	} else {
		expect(row.status).toBe("declined");
		expect(
			(await audits(harness, "action_declined")).map((a) => a.data),
		).toEqual([{ tool_name: TOOL, by: "dtmf" }]);
	}
}

describe("the decisive digit on the awaited, heard read-back (ruling I)", () => {
	test.each(NOT_DECISIVE)(
		"$name commits nothing, declines nothing, reaches the model and the read-back is repeated",
		async ({ entry }) => {
			const { registry, commits } = spiedRegistry();
			const call = await awaitedCall([{ events: say("Okay.") }], { registry });
			h = call.h;
			await expectAwaited(h, call.actionId);
			const events = await press(h, entry);
			expect(commits).not.toHaveBeenCalled();
			await expectUntouched(h, call.actionId);
			// The path ran: the keypad event reached the model, which answered.
			expect(h.scripted.requests).toHaveLength(2);
			expect(
				userTexts(h.scripted.requests[1]).some((t) =>
					t.startsWith("[keypad: caller pressed "),
				),
			).toBe(true);
			expect(said(events)[0]).toBe("Okay.");
			// Then code repeats the pending read-back.
			expect(said(events).join(" ")).toContain(call.content);
			expect(await audits(h, "read_back_repeated")).toHaveLength(1);
		},
	);

	test.each(DECISIVE)(
		"$name decides the read-back ($digit)",
		async ({ entry, digit }) => {
			const call = await awaitedCall([{ events: say("Okay.") }]);
			h = call.h;
			await expectAwaited(h, call.actionId);
			const events = await press(h, entry);
			await expectDecided(h, call.actionId, digit);
			if (digit === "1") expect(said(events)[0]).toBe(SAVED_LINE);
			// The input layer stores the entry cleaned to digits, * and # (spaces removed).
			const caller = (await turnsOf(h.db, h.session.callId)).filter(
				(t) => t.role === "caller",
			);
			expect(caller.at(-1)?.text).toBe(entry.trim());
		},
	);
});

describe("the decisive digit at the model-call cap, after the one keypad prompt (ruling I)", () => {
	/** limits.max_model_calls_per_call 1; "Sounds good." meets the cap: the keypad prompt, heard. */
	async function atTheCapPrompted() {
		const call = await awaitedCall([], {
			config: { ...CA, limits: { max_model_calls_per_call: 1 } },
		});
		h = call.h;
		const prompt = await reply(h, "Sounds good.");
		expect(said(prompt).join(" ")).toContain(KEYPAD_WORDS);
		await played(h, prompt);
		await expectAwaited(h, call.actionId);
		return { h, call };
	}

	test.each(NOT_DECISIVE)(
		"at the cap, $name closes the call for the limit and decides nothing",
		async ({ entry }) => {
			const { h: harness, call } = await atTheCapPrompted();
			const events = await press(harness, entry);
			await expectUntouched(harness, call.actionId);
			expect(said(events).at(-1)).toBe(LINES.limit_close);
			expect(actions(events)).toContain("hangup");
			expect((await audits(harness, "limit_reached"))[0]?.data).toMatchObject({
				limit: "model_calls",
			});
		},
	);

	test.each(DECISIVE)(
		"at the cap, $name goes on and decides the read-back ($digit), then the call closes",
		async ({ entry, digit }) => {
			const { h: harness, call } = await atTheCapPrompted();
			const events = await press(harness, entry);
			await expectDecided(harness, call.actionId, digit);
			expect(said(events).at(-1)).toBe(LINES.limit_close);
		},
	);
});
