// Task 13b Part M (fix round 1): shared helpers for the proofs that no caller input is dropped
// unscreened on a path that ends or diverts a turn before the normal handling. Test support
// only: synthetic caller values, the Visa test PAN, the configured lexicon's own number.
import { expect } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { calls, tasks } from "../../../src/db/schema.js";
import { SentenceSplitter } from "../../../src/domain/safety/index.js";
import { LINES } from "../../../src/receptionist/lines.js";
import type { SessionCore } from "../../../src/receptionist/session_core.js";
import {
	auditActions,
	collect,
	type Harness,
	loadLexicon,
	openSession,
	said,
	turnIdOf,
	turnsOf,
} from "./support.js";

export const EMERGENCY = "there's a fire in the kitchen";
export const ORDINARY = "I also need a new fence";
export const FIRST = "I need a new deck";
export const NAME = "Zorbo Testcaller";
/** A Luhn-valid test card number (Visa test range); never a real card. */
export const CARD = "4111 1111 1111 1111";
export const CARD_EMERGENCY = `${EMERGENCY} and my card is ${CARD}`;
export const SPOOL_TAIL = [LINES.spool_apology, LINES.fallback_ask_name];
export const URGENT_TITLE = "Urgent situation reported";

/** The all-digit entry of the configured emergency lexicon (Part L). */
export const NUMBER = (() => {
	const found = loadLexicon().phrases.find((p) => /^\d+$/.test(p));
	if (found === undefined)
		throw new Error("the lexicon has no all-digit entry");
	return found;
})();

export function script(harness: Harness): string[] {
	const splitter = new SentenceSplitter();
	return [
		...splitter.push(harness.config.emergency.script_text),
		...splitter.flush(),
	];
}

export function coreOf(harness: Harness): SessionCore {
	return (harness.session as unknown as { core: SessionCore }).core;
}

/** The script is spoken whole, once, as one run; returns where it starts. */
export function scriptAt(harness: Harness, spoken: string[]): number {
	const lines = script(harness);
	const at = spoken.indexOf(lines[0] ?? "");
	expect(at, JSON.stringify(spoken)).toBeGreaterThanOrEqual(0);
	expect(spoken.slice(at, at + lines.length)).toEqual(lines);
	expect(spoken.filter((s) => s === lines[0])).toHaveLength(1);
	return at;
}

/** `line` is spoken, after the whole script. */
export function expectAfterScript(
	harness: Harness,
	spoken: string[],
	line: string,
): void {
	const at = scriptAt(harness, spoken);
	const lineAt = spoken.indexOf(line);
	expect(lineAt, JSON.stringify(spoken)).toBeGreaterThanOrEqual(
		at + script(harness).length,
	);
}

/** No card digits anywhere in `value` (whole number, compact, or a group run). */
export function expectNoCard(value: unknown): void {
	const json = JSON.stringify(value);
	expect(json).not.toContain(CARD);
	expect(json).not.toContain(CARD.replace(/ /g, ""));
	expect(json).not.toContain("1111 1111");
}

export async function emergencyAudits(harness: Harness): Promise<number> {
	return (await auditActions(harness)).filter(
		(a) => a === "emergency_triggered",
	).length;
}

export async function urgentTasks(harness: Harness) {
	const callId = harness.session.callId;
	return (await harness.db.select().from(tasks)).filter(
		(t) => t.callId === callId && t.kind === "urgent",
	);
}

export async function callUrgent(
	harness: Harness,
): Promise<boolean | undefined> {
	const callId = harness.session.callId;
	return (await harness.db.select().from(calls)).find((c) => c.id === callId)
		?.urgent;
}

/** The stored caller turns' texts, oldest first (database up). */
export async function storedCallerTexts(harness: Harness): Promise<string[]> {
	return (await turnsOf(harness.db, harness.session.callId))
		.filter((t) => t.role === "caller")
		.map((t) => t.text);
}

/** The spool record's caller turns' texts (database down). */
export function spooledCallerTexts(harness: Harness): string[] {
	return (harness.spool.records[0]?.turns ?? [])
		.filter((t) => t.role === "caller")
		.map((t) => t.text);
}

/** The spool record's `urgent` field, whatever today's type says. */
export function spooledUrgent(harness: Harness): unknown {
	return (harness.spool.records[0] as { urgent?: unknown } | undefined)?.urgent;
}

/**
 * The emergency is recorded with the database up: one high-priority urgent task with the
 * fixed title, the call's urgent flag, one emergency_triggered audit.
 */
export async function expectUrgentInDatabase(harness: Harness): Promise<void> {
	const urgent = await urgentTasks(harness);
	expect(urgent).toHaveLength(1);
	expect(urgent[0]?.title).toBe(URGENT_TITLE);
	expect(await callUrgent(harness)).toBe(true);
	expect(await emergencyAudits(harness)).toBe(1);
}

/** Greeting and one normal model turn ("Okay."), with the database up; returns that turn's id. */
export async function normalStart(
	options: Parameters<typeof openSession>[0] = {},
): Promise<{ h: Harness; turnId: string }> {
	const h = await openSession({
		steps: [{ events: say("Okay.") }, { events: say("I understand.") }],
		...options,
	});
	await collect(h.session.greet());
	const events = await collect(
		h.session.handleInput({ kind: "speech", text: FIRST }),
	);
	expect(said(events)).toEqual(["Okay."]);
	expect(h.scripted.requests).toHaveLength(1);
	return { h, turnId: turnIdOf(events) };
}

/**
 * The /spoken report for the "Okay." turn arrives while the database is down: the session
 * marks the outage as pending, to be raised on the next input (the path under test).
 */
export async function pendingOutage(
	options: Parameters<typeof openSession>[0] = {},
): Promise<Harness> {
	const { h, turnId } = await normalStart(options);
	h.outage.goDown();
	expect(
		await h.session.noteSpoken(turnId, {
			text: "Okay.",
			was_interrupted: false,
		}),
	).toEqual({ ok: true });
	// The path ran: the outage is pending and the call is not yet in spool mode.
	expect(coreOf(h).pendingSpool).toBe(true);
	expect(coreOf(h).mode).toBe("normal");
	return h;
}
