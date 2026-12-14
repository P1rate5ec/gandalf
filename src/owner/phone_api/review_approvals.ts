import { createHash } from "node:crypto";
import { starsWords } from "../../domain/reviews/index.js";
import type { ConnectionsKit } from "../../services/connections/kit.js";
import type { ServiceDeps } from "../../services/deps.js";
import { decideReply, waitingReplies } from "../../services/reviews/replies.js";
import { clean, holdsCard, iso } from "./shapes.js";

/*
 * Replies to Google reviews in the phone's one list of approvals (D-167), kind `review`, id
 * `review:<uuid>`. The payload is exactly the words that go to Google on a yes; the summary says
 * whose review and how many stars. A yes posts in public, so it asks for Face ID like a send.
 */

export interface ReviewApproval {
	readonly id: string;
	readonly kind: "review";
	readonly title: string;
	readonly summary: string;
	readonly payload: string;
	readonly payload_sha256: string;
	readonly expires_at: string | null;
	readonly needs_face_id: boolean;
}

const sha256 = (text: string): string =>
	createHash("sha256").update(text, "utf8").digest("hex");

export const REVIEW_TITLE = "Post this reply on Google?";

export async function reviewApprovals(
	services: ServiceDeps,
): Promise<ReviewApproval[]> {
	return (await waitingReplies(services)).map((r) => {
		const payload = clean(r.comment);
		return {
			id: `review:${r.id}`,
			kind: "review",
			title: REVIEW_TITLE,
			summary: `${clean(r.reviewer ?? "A reviewer")}, ${starsWords(r.rating).toLowerCase()}`,
			payload,
			payload_sha256: sha256(payload),
			expires_at: iso(r.expires_at),
			needs_face_id: true,
		};
	});
}

export type ReviewApprovalDecision =
	| {
			readonly outcome:
				| "approved"
				| "declined"
				| "changed"
				| "expired"
				| "refused";
	  }
	| { readonly refused: "not_found" | "already_answered" | "holds_card" };

export async function decideReviewApproval(
	services: ServiceDeps,
	kit: ConnectionsKit | undefined,
	input: { id: string; answer: "approve" | "decline"; shown_sha256: string },
): Promise<ReviewApprovalDecision> {
	const listed = (await waitingReplies(services)).find(
		(r) => r.id === input.id,
	);
	if (listed !== undefined) {
		if (sha256(clean(listed.comment)) !== input.shown_sha256)
			return { outcome: "changed" };
		if (input.answer === "approve" && holdsCard(listed.comment))
			return { refused: "holds_card" };
	}
	const decided = await decideReply(services, kit, {
		id: input.id,
		answer: input.answer,
		// The phone's hash matched the words now; the reply is decided by its own stored hash.
		shown_sha256: listed?.comment_sha256 ?? "0".repeat(64),
	});
	switch (decided.outcome) {
		case "posted":
			return { outcome: "approved" };
		case "declined":
		case "changed":
		case "expired":
			return { outcome: decided.outcome };
		case "not_found":
			return { refused: "not_found" };
		case "already_answered":
			return { refused: "already_answered" };
		default:
			return { outcome: "refused" };
	}
}
