// Task 13b Part L: a keyed emergency number is an emergency. A keypad entry whose digits, with
// trailing `#` removed, are EXACTLY an all-digit entry of the emergency lexicon takes the same
// first-emergency path as speech (script, urgent mark, task), after the card path and before
// any read-back handling or database access in the turn. A longer entry that merely contains
// those digits does not. The number comes from the configured lexicon, not a literal.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { calls, tasks } from "../../../src/db/schema.js";
import { SentenceSplitter } from "../../../src/domain/safety/index.js";
import { LINES } from "../../../src/receptionist/lines.js";
import { PRIORITY_HIGH } from "../../../src/services/intake.js";
import { awaitedCall } from "./confirmation_flow_support.js";
import { DECISIONS, expectAwaited, PAN, press } from "./keypad_flow_support.js";
import { actionRow } from "./one_pending_support.js";
import {
	auditActions,
	collect,
	type Harness,
	loadLexicon,
	openSession,
	said,
} from "./support.js";

/** The all-digit entry of the configured emergency lexicon. */
const NUMBER = (() => {
	const found = loadLexicon().phrases.find((p) => /^\d+$/.test(p));
	if (found === undefined)
		throw new Error("the lexicon has no all-digit entry");
	return found;
})();

let h: Harness | undefined;
afterEach(async () => {
	h?.outage.goUp();
	await h?.close();
	h = undefined;
});

function script(harness: Harness): string[] {
	const splitter = new SentenceSplitter();
	return [
		...splitter.push(harness.config.emergency.script_text),
		...splitter.flush(),
	];
}

/** `lines` appear in `spoken` as one contiguous run; returns where it starts. */
function runAt(spoken: string[], lines: string[]): number {
	const at = spoken.indexOf(lines[0] ?? "");
	expect(at, JSON.stringify(spoken)).toBeGreaterThanOrEqual(0);
	expect(spoken.slice(at, at + lines.length)).toEqual(lines);
	return at;
}

async function emergencyAudits(harness: Harness): Promise<number> {
	return (await auditActions(harness)).filter(
		(a) => a === "emergency_triggered",
	).length;
}

async function urgentTasks(harness: Harness) {
	const callId = harness.session.callId;
	return (await harness.db.select().from(tasks)).filter(
		(t) => t.callId === callId && t.kind === "urgent",
	);
}

async function callUrgent(harness: Harness): Promise<boolean | undefined> {
	const callId = harness.session.callId;
	return (await harness.db.select().from(calls)).find((c) => c.id === callId)
		?.urgent;
}

describe("a keyed emergency number is an emergency (Task 13b Part L)", () => {
	test("the lexicon's own number is all digits (precondition)", () => {
		expect(NUMBER).toMatch(/^\d+$/);
	});

	test.each([
		["the number", ""],
		["the number with a trailing #", "#"],
	])("%s on a normal call: the emergency path, once", async (_label, tail) => {
		h = await openSession({ steps: [{ events: say("Okay.") }] });
		await collect(h.session.greet());
		const spoken = said(await press(h, `${NUMBER}${tail}`));
		runAt(spoken, script(h));
		expect(h.scripted.requests).toHaveLength(0);
		expect(await emergencyAudits(h)).toBe(1);
		const urgent = await urgentTasks(h);
		expect(urgent).toHaveLength(1);
		expect(urgent[0]?.priority).toBe(PRIORITY_HIGH);
		expect(await callUrgent(h)).toBe(true);
		// First hit only: the same entry again does not repeat the script.
		const again = said(await press(h, `${NUMBER}${tail}`));
		expect(again).not.toContain(script(h)[0]);
		expect(await emergencyAudits(h)).toBe(1);
	});

	test.each([
		["the number with a digit after it", () => `${NUMBER}0`],
		["the number with a digit before it", () => `1${NUMBER}`],
		["a ten-digit number containing it", () => `416${NUMBER}0123`.slice(0, 10)],
	])(
		"%s: no emergency; the key reaches the model as before",
		async (_label, entry) => {
			const digits = entry();
			expect(digits).toContain(NUMBER);
			expect(digits).not.toBe(NUMBER);
			h = await openSession({ steps: [{ events: say("Okay.") }] });
			await collect(h.session.greet());
			const spoken = said(await press(h, digits));
			expect(spoken).not.toContain(script(h)[0]);
			expect(h.scripted.requests).toHaveLength(1);
			expect(await emergencyAudits(h)).toBe(0);
			expect(await urgentTasks(h)).toEqual([]);
			expect(await callUrgent(h)).toBe(false);
		},
	);

	test("a card entry containing the number: the card path, no emergency", async () => {
		h = await openSession({ steps: [{ events: say("Okay.") }] });
		await collect(h.session.greet());
		const spoken = said(await press(h, `${NUMBER}*${PAN}`));
		expect(spoken).toEqual([LINES.no_payment_details]);
		expect(await auditActions(h)).toContain("card_redacted");
		expect(await emergencyAudits(h)).toBe(0);
		expect(await urgentTasks(h)).toEqual([]);
		expect(h.scripted.requests).toHaveLength(0);
	});

	test("with a read-back awaited, the number neither commits nor declines, and the read-back is repeated after the script", async () => {
		const call = await awaitedCall([
			{ events: say("Anything else?") },
			{ events: say("Anything else?") },
		]);
		h = call.h;
		await expectAwaited(h, call.actionId);
		const spoken = said(await press(h, NUMBER));
		const at = runAt(spoken, script(h));
		const row = await actionRow(h, call.actionId);
		expect(row.status).toBe("proposed");
		const recorded = await auditActions(h);
		for (const absent of DECISIONS)
			expect(recorded, absent).not.toContain(absent);
		expect(await emergencyAudits(h)).toBe(1);
		const afterScript = spoken.slice(at + script(h).length).join(" ");
		expect(afterScript).toContain(row.readBack);
	});

	test("with the database down on that turn: the script is spoken and the spooled record is urgent", async () => {
		h = await openSession({ steps: [{ events: say("Okay.") }] });
		await collect(h.session.greet());
		expect(
			said(
				await collect(
					h.session.handleInput({ kind: "speech", text: "I need a new deck" }),
				),
			),
		).toContain("Okay.");
		h.outage.goDown();
		const spoken = said(await press(h, NUMBER));
		expect(runAt(spoken, script(h))).toBe(0);
		expect(spoken.slice(-2)).toEqual([
			LINES.spool_apology,
			LINES.fallback_ask_name,
		]);
		const summary = await h.session.end("caller_hangup");
		expect(summary.is_urgent).toBe(true);
		expect(h.spool.records).toHaveLength(1);
		expect(
			(h.spool.records[0] as { urgent?: unknown } | undefined)?.urgent,
		).toBe(true);
	});
});
