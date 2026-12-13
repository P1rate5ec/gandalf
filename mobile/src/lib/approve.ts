import { isApiError } from "../api/client";
import type { Approval, ApprovalAnswer, ApprovalOutcome, ApprovalRefusal, GandalfApi } from "../api/types";
import type { BiometricResult } from "./biometric";
import { containsCardNumber } from "./format";
import { REFUSAL_WORDS } from "./refusals";
import { sha256Hex } from "./sha";

export type DecideResult =
	| { done: true; outcome: ApprovalOutcome }
	| { done: false; why: "refused"; refusal: ApprovalRefusal; message: string }
	| { done: false; why: "biometric" | "card_number" | "not_what_was_shown"; message: string; unavailable?: boolean };

const REFUSALS: ApprovalRefusal[] = ["not_found", "already_answered", "unavailable", "holds_card"];

/**
 * The digest to send for what this phone showed, or null when the computer's `payload_sha256` is
 * not the digest of those bytes.
 *
 * As built (src/owner/phone_api/approvals.ts) the computer checks `shown_sha256` against the SHA-256
 * of the UTF-8 payload it lists: for `message`, `follow_up` and `campaign` that is exactly the
 * `payload` string; for `assistant` it is the stored hash of the proposal's raw text, which equals
 * the shown text unless the computer had to write invisible characters or hide a card number. The
 * phone hashes the bytes it showed and sends that digest only when it matches: it never approves
 * bytes it did not show.
 */
export async function shownDigest(a: Approval): Promise<string | null> {
	const shown = await sha256Hex(a.payload);
	return shown === a.payload_sha256.toLowerCase() ? shown : null;
}

/** Answers one approval, by the digest of the payload this phone actually showed. */
export async function decide(
	api: GandalfApi,
	a: Approval,
	answer: ApprovalAnswer,
	confirm: (prompt: string) => Promise<BiometricResult>,
): Promise<DecideResult> {
	if (answer === "approve" && containsCardNumber(a.payload)) {
		return { done: false, why: "card_number", message: REFUSAL_WORDS.holds_card! };
	}
	const digest = await shownDigest(a);
	if (digest === null) {
		return {
			done: false,
			why: "not_what_was_shown",
			message: "What the computer sent doesn't match its own fingerprint, so the phone can't answer it. Answer this one on the computer.",
		};
	}
	if (answer === "approve" && a.needs_face_id) {
		const b = await confirm(`Approve: ${a.title}`);
		if (!b.ok) return { done: false, why: "biometric", message: b.message, unavailable: b.reason === "unavailable" };
	}
	try {
		const r = await api.answerApproval(a.id, answer, digest);
		return { done: true, outcome: r.outcome };
	} catch (e) {
		if (isApiError(e) && (REFUSALS as string[]).includes(e.code)) {
			const refusal = e.code as ApprovalRefusal;
			return { done: false, why: "refused", refusal, message: REFUSAL_WORDS[refusal]! };
		}
		throw e;
	}
}

export const OUTCOME_WORDS: Record<ApprovalOutcome, string> = {
	approved: "Approved.",
	declined: "Declined. Nothing was done.",
	changed: REFUSAL_WORDS.changed!,
	expired: REFUSAL_WORDS.expired!,
};

const KIND_LABEL: Record<string, string> = {
	assistant: "Your assistant",
	message: "Message",
	follow_up: "Automatic message",
	campaign: "Campaign",
};

export function approvalKindLabel(kind: string): string {
	const known = KIND_LABEL[kind];
	if (known) return known;
	const words = kind.replace(/_/g, " ").trim();
	return words ? words[0]!.toUpperCase() + words.slice(1) : "Request";
}

/** `message:<id>` → `<id>` (the outgoing message's id), else null. */
export function messageIdOf(approvalId: string): string | null {
	return approvalId.startsWith("message:") ? approvalId.slice("message:".length) : null;
}
