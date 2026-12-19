import type { Result } from "../../domain/shared/result.js";
import type { DocumentSeen, DocumentShown } from "./release.js";

/*
 * What waits for the owner's yes, as one list (F-04). The messages come through a port: they are the
 * owner's own service (src/services/owner/outbound_approval.ts), which src/cli/admin_server.ts hands
 * in, so that nothing here or in the pages imports it.
 */

/** One waiting message, its exact words and its whole address. */
export interface WaitingWords {
	readonly id: string;
	readonly channel: string;
	readonly to: string;
	readonly template: string;
	readonly body: string;
	readonly created_at: Date;
	readonly contact_id: string | null;
	readonly recipient_name: string | null;
	readonly content_sha256: string;
	/** What the written-draft check finds in the words now (D-179); shown beside a yes. */
	readonly flags?: readonly DraftFlagShown[];
}

/** One thing the written-draft check found (D-179): its code, and why, in the program's words. */
export interface DraftFlagShown {
	readonly code: string;
	readonly why: string;
}

/** What was on the screen: both parts are always compared. */
export interface MessageAnswer {
	readonly message_id: string;
	readonly content_sha256: string;
	/** null: it was shown without one. */
	readonly document: DocumentSeen | null;
	/** The written-draft check's codes that were shown with it (`flagsSeen`); left out: none were. */
	readonly flags_seen?: string | undefined;
}

export type AnswerError =
	| {
			readonly code:
				| "not_found"
				| "not_waiting"
				| "no_name"
				| "changed"
				| "bad_words"
				| "has_document"
				| "holds_card";
	  }
	| { readonly code: "document_refused"; readonly message: string }
	/** The written-draft check flags it (D-179) and the yes was not shown why. */
	| { readonly code: "flagged"; readonly reasons: readonly string[] };
export type AnswerResult = Result<{ message_id: string }, AnswerError>;

export interface MessagePort {
	list(): Promise<readonly WaitingWords[]>;
	approve(input: MessageAnswer): Promise<AnswerResult>;
	drop(input: MessageAnswer): Promise<AnswerResult>;
	change(input: {
		message_id: string;
		content_sha256: string;
		body: string;
	}): Promise<AnswerResult>;
}

interface Item {
	readonly id: string;
	/** 0: it carries money. 1: messages and facts. 2: the assistant's. */
	readonly group: 0 | 1 | 2;
	readonly created_at: Date;
	readonly expires_at: Date | null;
	/** The assistant is asking about this too; its own line is left out. */
	readonly assistant_asks: boolean;
	/** What becomes of it without an answer; the page adds the time of `expires_at`. */
	readonly if_nothing: string;
	/** Where it is answered, when that is not here. */
	readonly link: string | null;
}

export interface MessageItem extends Item {
	readonly kind: "message";
	readonly channel: string;
	readonly to: string;
	readonly recipient_name: string | null;
	readonly contact_id: string | null;
	readonly template: string;
	readonly body: string;
	readonly content_sha256: string;
	readonly document: DocumentShown | null;
	/** What the written-draft check finds in the words (D-179); a yes says it was shown these. */
	readonly flags: readonly DraftFlagShown[];
	/** The program makes it again when the visit moves, without the owner's words (C9). */
	readonly about_visit: boolean;
}

export interface FollowUpItem extends Item {
	readonly kind: "follow_up";
	readonly trigger_id: string;
	readonly channel: string;
	readonly to: string | null;
	readonly recipient_name: string | null;
	readonly contact_id: string | null;
	readonly body: string | null;
	readonly payload_sha256: string | null;
	readonly shown_sha256: string | null;
	readonly can_approve: boolean;
}

export interface CampaignItem extends Item {
	readonly kind: "campaign";
	readonly trigger_id: string;
	readonly subject: string | null;
	readonly audience_count: number;
	readonly templates: readonly { channel: string; body: string }[];
	readonly first_names: readonly string[];
	readonly content_sha256: string;
}

export interface BuyerRequestItem extends Item {
	readonly kind: "buyer_request";
	readonly product: string;
	readonly quantity: number;
	readonly asks_for: string;
	readonly unit_price_minor: number | null;
	readonly currency: string | null;
}

export interface ProposedFactItem extends Item {
	readonly kind: "proposed_fact";
	readonly words: string;
}

export interface AssistantItem extends Item {
	readonly kind: "assistant";
	readonly summary: string;
}

export type ApprovalItem =
	| MessageItem
	| FollowUpItem
	| CampaignItem
	| BuyerRequestItem
	| ProposedFactItem
	| AssistantItem;
export type ApprovalKind = ApprovalItem["kind"];

export interface Approvals {
	readonly items: readonly ApprovalItem[];
	/** Of everything that was read, whatever the limit. */
	readonly total: number;
	/** The sources that could not be read, by name: none of them is empty. */
	readonly failed: readonly string[];
	/** A source was read to the most that is read of it. */
	readonly may_be_more: boolean;
}
