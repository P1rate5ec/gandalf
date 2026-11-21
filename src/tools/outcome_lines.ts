import type { BusinessConfig } from "../config/business.js";
import type { ToolStatus } from "./types.js";

/** Outcome lines the server speaks after a tool acts (K-02). Built by code, never by the model. */
export const OUTCOME = {
	details_saved: "Thank you, I've saved your details.",
	passed_to_team: "I've passed that to the team.",
	done: "That's done.",
	not_completed:
		"I'm sorry, that didn't go through. Someone from the team will follow up with you.",
	/**
	 * Wave 3 (K-01), the plan's table "Spoken lines": each a frozen list, the main line first,
	 * then the variants a repeat on the same call speaks (spokenVariant). Proposed wording, FOR
	 * BOBBY TO CHECK (D-075). SL-2: a cancel or move request became an owner task.
	 */
	change_requested: Object.freeze([
		"I can't change appointments myself, so I've passed your request to the team. Nothing has changed for now.",
		"I've passed that to the team as well. Nothing has changed for now.",
	] as const),
	/** SL-3: the caller asked what is booked; the request became an owner task. */
	appointments_by_team: Object.freeze([
		"I can't go through appointments on this call, so I've asked the team to help you with that.",
		"I've asked the team about that as well. I can't go through appointments on this call.",
	] as const),
	/** SL-4: a tier-3 request on a call with no caller ID and nothing confirmed on the call. */
	change_no_contact: Object.freeze([
		"I'll pass that to the team. What's the best number for them to reach you on?",
		"I'll pass that on too. Which number should the team use for you?",
	] as const),
} as const;

/** Every line a tier-3 request may speak (the registry keeps no other; task 3b). Frozen. */
export const TIER3_LINES: readonly string[] = Object.freeze([
	...OUTCOME.change_requested,
	...OUTCOME.appointments_by_team,
	...OUTCOME.change_no_contact,
]);

/** H1: the owner task that makes a spoken `OUTCOME.not_completed` true. */
export const FOLLOW_UP_TASK_TITLE = "A request did not go through on the call";

/** A spoken price followed by the configured line saying prices are confirmed in writing. */
export function withQuoteLine(config: BusinessConfig, text: string): string {
	return `${text} ${config.pricing.quote_confirmation_line}`;
}

/** The line spoken for a commit that returned no words of its own, by its status. */
export function fallbackOutcome(status: ToolStatus): string {
	return status === "ok" ? OUTCOME.done : OUTCOME.not_completed;
}
