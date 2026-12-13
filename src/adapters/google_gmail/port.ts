import type { AccessToken, ApiResult } from "../oauth/port.js";

/*
 * Gmail, as Gandalf may use it (D-157): read the messages of one label, and create a draft. There
 * is no send here, on purpose: Gandalf never sends mail through Gmail. The owner sends a draft from
 * Gmail himself. gmail.compose would allow sending; this port, its HTTP adapter and its fake have no
 * such call (tests/unit/connections/never_send.test.ts).
 */

export interface GmailMessage {
	readonly id: string;
	readonly thread_id: string;
	/** The From header as received. */
	readonly from: string;
	readonly subject: string;
	/** The Message-ID header, for In-Reply-To and References of a reply. */
	readonly message_id: string | null;
	readonly references: string | null;
	readonly received_at: Date;
	/** The text/plain part, or Gmail's snippet when there is none. */
	readonly text: string;
}

export interface GmailDraftInput {
	readonly thread_id: string | null;
	readonly to: string;
	readonly subject: string;
	readonly body: string;
	readonly in_reply_to: string | null;
	readonly references: string | null;
}

export interface GmailPort {
	profile(): Promise<ApiResult<{ email: string }>>;
	labels(): Promise<ApiResult<{ id: string; name: string }[]>>;
	/** Newest first, at most `max`, never mail the owner sent. */
	messageIds(input: {
		label_id: string;
		newer_than_days: number;
		max: number;
	}): Promise<ApiResult<string[]>>;
	message(id: string): Promise<ApiResult<GmailMessage>>;
	createDraft(input: GmailDraftInput): Promise<ApiResult<{ draft_id: string }>>;
}

export type GmailFactory = (token: AccessToken) => GmailPort;
