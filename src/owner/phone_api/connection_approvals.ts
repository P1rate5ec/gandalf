import { createHash } from "node:crypto";
import {
	decideDraft,
	waitingDrafts,
} from "../../services/connections/drafts.js";
import type { ConnectionsKit } from "../../services/connections/kit.js";
import type { ServiceDeps } from "../../services/deps.js";
import { clean, holdsCard, iso, type Money, money } from "./shapes.js";

/*
 * The connections' drafts in the phone's one list of approvals (D-157), kind `connection`, id
 * `connection:<uuid>`: a reply or reminder for the owner's Gmail drafts (never sent by Gandalf),
 * or a visit for his calendar. The hash is of the exact words shown; the draft's own stored hash
 * is of the same words (a card number in them can be shown only removed, so such a draft is
 * answered on the computer).
 */

export interface ConnectionApproval {
	readonly id: string;
	readonly kind: "connection";
	readonly title: string;
	readonly summary: string;
	readonly payload: string;
	readonly payload_sha256: string;
	readonly expires_at: string | null;
	readonly money?: Money;
	readonly needs_face_id: boolean;
}

const sha256 = (text: string): string =>
	createHash("sha256").update(text, "utf8").digest("hex");

const TITLES = {
	gmail_reply: "Put this reply in your Gmail drafts?",
	invoice_reminder: "Put this reminder in your Gmail drafts?",
	calendar_visit: "Add this visit to your calendar?",
} as const;

export async function connectionApprovals(
	services: ServiceDeps,
): Promise<ConnectionApproval[]> {
	return (await waitingDrafts(services)).map((d) => {
		const payload = clean(d.payload);
		return {
			id: `connection:${d.id}`,
			kind: "connection",
			title: TITLES[d.kind],
			summary: clean(d.title),
			payload,
			payload_sha256: sha256(payload),
			expires_at: iso(d.expires_at),
			...(d.money === null
				? {}
				: { money: money(d.money.minor, d.money.currency) }),
			// Words meant for a customer (even as a draft) are guarded like a send.
			needs_face_id: d.kind !== "calendar_visit",
		};
	});
}

export type ConnectionDecision =
	| {
			readonly outcome:
				| "approved"
				| "declined"
				| "changed"
				| "expired"
				| "refused";
	  }
	| { readonly refused: "not_found" | "already_answered" | "holds_card" };

export async function decideConnectionApproval(
	services: ServiceDeps,
	kit: ConnectionsKit | undefined,
	input: { id: string; answer: "approve" | "decline"; shown_sha256: string },
): Promise<ConnectionDecision> {
	const listed = (await waitingDrafts(services)).find((d) => d.id === input.id);
	if (listed !== undefined) {
		if (sha256(clean(listed.payload)) !== input.shown_sha256)
			return { outcome: "changed" };
		if (input.answer === "approve" && holdsCard(listed.payload))
			return { refused: "holds_card" };
	}
	const decided = await decideDraft(services, kit, {
		id: input.id,
		answer: input.answer,
		// The phone's hash matched the words now; the draft is decided by its own stored hash.
		shown_sha256: listed?.payload_sha256 ?? "0".repeat(64),
	});
	switch (decided.outcome) {
		case "approved":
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
