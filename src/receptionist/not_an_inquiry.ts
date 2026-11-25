import { saysWrongNumber } from "../domain/speech/index.js";
import type { SessionCore } from "./session_core.js";

// L-18: a wrong number or a spam call is kept and labelled, but asks nothing of the owner. Only a
// short, quiet call qualifies; anything recorded, urgent, or longer keeps its tasks (invariant 7).

const MAX_CALLER_TURNS = 4;

export type NotAnInquiry = "wrong_number" | "spam";

export const NOT_AN_INQUIRY_WORDS: Readonly<Record<NotAnInquiry, string>> = {
	wrong_number: "Wrong number.",
	spam: "Sales or spam call.",
};

/** What the caller's own last words, or the model's reason for ending the call, say this was. */
export function notAnInquiry(core: SessionCore): NotAnInquiry | undefined {
	if (core.isUrgent || core.emergencyDelivered || core.callerAskedForHuman)
		return undefined;
	const spoken = core.transcript.filter((t) => t.role === "caller");
	if (spoken.length === 0 || spoken.length > MAX_CALLER_TURNS) return undefined;
	const last = spoken.at(-1);
	if (last !== undefined && saysWrongNumber(last.text)) return "wrong_number";
	return core.endedAs;
}
