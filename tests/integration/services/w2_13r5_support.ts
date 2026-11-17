// Round 5 of the outage path's failing proofs (review GR-1 to GR-3 and the test gaps of the last
// scoped check of round 4): shared helpers for the files named w2_13r5_*. Test support only.
// Every caller value is synthetic; card digits are assembled at run time from parts.
//
// THE RULE (the coordinator's ruling on GR-1 and GR-2), by outcome: captured digits live in
// exactly two places, the transcript turn (redacted by its id when they prove to be a card) and
// the contact's phone fields (withdrawn when they prove to be card digits). Nowhere else: never in
// a task's title or body, an audit payload or any other column.
// - A confirmed phone, raw or E.164, is never overwritten by an unverified save and never
//   withdrawn.
// - An unverified phone is ALWAYS withdrawn when its digits prove to be part of a card, whether or
//   not the contact also holds a confirmed phone.
// The seam is the stored outcome only: whether a raw phone is confirmed is not recorded today
// (`phone_verified_at` is the E.164 number's), so the implementer may add a marker or derive it.
import { eq } from "drizzle-orm";
import { expect } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import type { Database } from "../../../src/db/client.js";
import { auditEvents, calls, tasks } from "../../../src/db/schema.js";
import type { CallSession } from "../../../src/receptionist/types.js";
import {
	collect,
	type Harness,
	played,
	said,
	tools,
} from "../../unit/receptionist/support.js";
import { cardDigitsIn } from "./w2_13r2_support.js";
import { CANADA, MODEL_DOWN, speakIn } from "./w2_13r4_support.js";

/** The shipped configuration (no default country) and one with a default country. */
export const CONFIGS = [
	["shipped config, no default country", {}],
	["a default country", CANADA],
] as const;

/** The number the caller confirms through the model's read-back (never part of a card). */
export const CONFIRMED_SPOKEN = "416 555 0177";
/** A second, ordinary number the caller gives later (never part of a card). */
export const SECOND_SPOKEN = "it's 647 555 0199";
export const SECOND_DIGITS = "6475550199";

/**
 * Model steps: `save_caller_details` with the name and `phone`, an answer after the caller's
 * "yes", then the model is down (the fallback machine runs from the next caller turn on).
 */
export function confirmThenModelDown(phone: string) {
	return [
		tools({
			id: "s1",
			name: "save_caller_details",
			args: { full_name: "Zorbo Testcaller", phone },
		}),
		{ events: say("Anything else I can help with?") },
		...MODEL_DOWN,
	];
}

/**
 * Greets, gives the name and number, hears the read-back and says "yes": the model's
 * save_caller_details commits the number CONFIRMED (raw in the shipped configuration, E.164
 * with a default country). Fails the test when the save was not confirmed.
 */
export async function confirmByModel(
	session: CallSession,
	h: Harness,
	spoken = CONFIRMED_SPOKEN,
): Promise<void> {
	await collect(session.greet());
	await played(h, await speakIn(session, `I'm Zorbo Testcaller, ${spoken}`));
	expect(
		said(await speakIn(session, "yes, that's right")),
		"the number was confirmed (precondition)",
	).toContain("Thank you, I've saved your details.");
}

export interface TaskText {
	kind: string;
	status: string;
	title: string;
	body: string;
	call_id: string | null;
}

export async function tasksOf(db: Database): Promise<TaskText[]> {
	return (await db.select().from(tasks)).map((t) => ({
		kind: t.kind,
		status: t.status,
		title: t.title,
		body: t.body ?? "",
		call_id: t.callId,
	}));
}

/** Every task title or body and every audit payload holding 8 or more consecutive card digits. */
export async function cardDigitsInTasksAndAudit(
	db: Database,
): Promise<string[]> {
	const found: string[] = [];
	for (const t of await tasksOf(db))
		found.push(...cardDigitsIn("task", [t.title, t.body]));
	for (const a of await db.select().from(auditEvents))
		found.push(...cardDigitsIn(`audit ${a.action}`, a.data));
	return found;
}

/** Every task title or body and audit payload holding the digits `digits` (spacing ignored). */
export async function digitsInTasksAndAudit(
	db: Database,
	digits: string,
): Promise<string[]> {
	const holds = (text: string) => text.replace(/\D/g, "").includes(digits);
	const found: string[] = [];
	for (const t of await tasksOf(db))
		for (const text of [t.title, t.body])
			if (holds(text)) found.push(`task: ${text.slice(0, 160)}`);
	for (const a of await db.select().from(auditEvents))
		if (holds(JSON.stringify(a.data ?? {})))
			found.push(`audit ${a.action}: ${JSON.stringify(a.data)}`);
	return found;
}

/** The caller ID the call row keeps (the owner can always call back on it). */
export async function callerIdOf(
	db: Database,
	call_id: string,
): Promise<string | null | undefined> {
	const [row] = await db
		.select({ from: calls.fromE164 })
		.from(calls)
		.where(eq(calls.id, call_id));
	return row?.from;
}
