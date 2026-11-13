// Helpers for the wave 2 task 12 proofs (keypad_flow*.test.ts): a keypad digit on the awaited,
// heard read-back. The event lines are written out verbatim (src/receptionist/lines.ts), so a
// proof fails on the behaviour, not on a missing export.
import { expect, vi } from "vitest";
import type { LlmRequest } from "../../../src/adapters/llm/port.js";
import { EVENTS } from "../../../src/receptionist/lines.js";
import type { OutputEvent } from "../../../src/receptionist/types.js";
import { latestHeard } from "../../../src/services/pending_actions.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import { coreOf, EVENT_TEXT } from "./confirmation_flow_support.js";
import { actionRow } from "./one_pending_support.js";
import { TOOL, userTexts } from "./reask_support.js";
import { collect, type Harness } from "./support.js";

/** Audit actions that record a decision on a pending action (none may appear for a no-op key). */
export const DECISIONS = [
	"action_confirmed",
	"action_committed",
	"action_declined",
	"action_superseded",
	"action_refused",
] as const;

/**
 * The nothing-saved event, by its constant: Task 13 changes its text, so no proof here pins a
 * literal copy of it.
 */
export const NOTHING_SAVED = EVENTS.nothing_saved;

/** A test PAN (Visa test range); never a real card. */
export const PAN = "4111111111111111";

/** The caller presses `digits` on the keypad. */
export function press(h: Harness, digits: string): Promise<OutputEvent[]> {
	return collect(h.session.handleInput({ kind: "dtmf", digits }));
}

/**
 * A public registry whose `confirmAndCommit` is spied on. A key that must be a no-op never
 * reaches it, so a gate that tries the latest proposed (or a superseded) action is caught even
 * when the database refuses the commit.
 */
export function spiedRegistry() {
	const registry = createPublicToolRegistry();
	const commits = vi.spyOn(registry, "confirmAndCommit");
	return { registry, commits };
}

/** Positive precondition: `action_id` is pending, heard, the latest heard, and awaited. */
export async function expectAwaited(
	h: Harness,
	action_id: string,
): Promise<void> {
	const row = await actionRow(h, action_id);
	expect(row.status).toBe("proposed");
	expect(row.readBackSpokenAt).not.toBeNull();
	expect((await latestHeard(h.services, h.session.callId))?.id).toBe(action_id);
	expect(coreOf(h).awaitingReplyFor).toBe(action_id);
}

/** The keypad event for `digits` (with or without an outcome part). */
function isKeypadEvent(text: string, digits: string): boolean {
	const prefix = `[keypad: caller pressed ${digits}`;
	return (
		text.startsWith(prefix) &&
		(text[prefix.length] === "]" || text[prefix.length] === ";")
	);
}

/** The key reached the model as its keypad event, followed at once by the nothing-saved event. */
export function expectKeyThenNothingSaved(
	request: LlmRequest | undefined,
	digits: string,
): void {
	const users = userTexts(request);
	const at = users.findIndex((t) => isKeypadEvent(t, digits));
	expect(at, JSON.stringify(users)).toBeGreaterThanOrEqual(0);
	expect(users[at + 1], JSON.stringify(users)).toBe(NOTHING_SAVED);
}

/** `text` is the task-10 action_outcome event for TOOL; returns its JSON (status, code, data only). */
export function outcomeOf(text: string): Record<string, unknown> {
	const [prefix, suffix] = EVENT_TEXT.action_outcome(TOOL, "\u0000").split(
		"\u0000",
	) as [string, string];
	expect(text.startsWith(prefix), text).toBe(true);
	expect(text.endsWith(suffix), text).toBe(true);
	const json = JSON.parse(
		text.slice(prefix.length, text.length - suffix.length),
	) as Record<string, unknown>;
	expect(
		Object.keys(json).every((k) => ["status", "code", "data"].includes(k)),
		JSON.stringify(json),
	).toBe(true);
	return json;
}
