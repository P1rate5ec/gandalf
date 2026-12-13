import type { Approval, ApprovalAnswer, ApprovalOutcome, GandalfApi } from "../api/types";
import type { BiometricResult } from "./biometric";
import { containsCardNumber } from "./format";
import { sha256Hex } from "./sha";

export type DecideResult =
	| { done: true; outcome: ApprovalOutcome }
	| { done: false; why: "biometric" | "card_number"; message: string; unavailable?: boolean };

/**
 * Answers one approval. The digest sent is of the payload bytes this phone actually showed, so
 * the computer can refuse if what it would act on is not what the owner saw (contract v1).
 */
export async function decide(
	api: GandalfApi,
	a: Approval,
	answer: ApprovalAnswer,
	confirm: (prompt: string) => Promise<BiometricResult>,
): Promise<DecideResult> {
	if (answer === "approve" && containsCardNumber(a.payload)) {
		return { done: false, why: "card_number", message: "This has what looks like a card number in it, so it can't be approved from the phone." };
	}
	if (answer === "approve" && a.needs_face_id) {
		const b = await confirm(`Approve: ${a.title}`);
		if (!b.ok) return { done: false, why: "biometric", message: b.message, unavailable: b.reason === "unavailable" };
	}
	const shown = await sha256Hex(a.payload);
	const r = await api.answerApproval(a.id, answer, shown);
	return { done: true, outcome: r.outcome };
}

export const OUTCOME_WORDS: Record<ApprovalOutcome, string> = {
	approved: "Approved.",
	declined: "Declined. Nothing was done.",
	changed: "It changed since you looked. Nothing was done; check the new version.",
	expired: "It ran out before you answered. Nothing was done.",
};
