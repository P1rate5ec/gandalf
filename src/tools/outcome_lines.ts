import type { BusinessConfig } from "../config/business.js";
import type { ToolStatus } from "./types.js";

/** Outcome lines the server speaks after a tool acts (K-02). Built by code, never by the model. */
export const OUTCOME = {
	details_saved: "Thank you, I've saved your details.",
	passed_to_team: "I've passed that to the team.",
	done: "That's done.",
	not_completed:
		"I'm sorry, that didn't go through. Someone from the team will follow up with you.",
} as const;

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
