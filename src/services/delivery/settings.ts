import type { MessageChannel } from "../../adapters/messaging/port.js";
import type { DeliverySource } from "../../db/schema.js";
import type { DraftFlag } from "../../domain/delivery/draft_check.js";
import type { AllowList, DeliveryFacts } from "../../domain/delivery/judge.js";

/** What the delivery worker and the text replies are configured with (config/carrier_env.ts). */
export interface DeliverySettings {
	readonly outbound_messages: boolean;
	readonly follow_ups: boolean;
	readonly owner_alerts: boolean;
	readonly text_replies: boolean;
	readonly allow_list: AllowList;
	/** Nothing made before this is ever sent; undefined: nothing is sent. */
	readonly since: Date | undefined;
	readonly max_age_ms: number;
	readonly daily_cap: number;
	readonly daily_cap_per_recipient: number;
	readonly reply_daily_cap: number;
	readonly reply_daily_cap_per_recipient: number;
	readonly channels: ReadonlySet<MessageChannel>;
	readonly alert: {
		readonly channel: "sms" | "whatsapp";
		readonly first: string | undefined;
		readonly second: string | undefined;
		readonly chase_ms: number;
		readonly max_per_person: number;
	};
}

/** One message that might go, named by its source; what it says is read when it is judged. */
export interface Candidate {
	readonly source: DeliverySource;
	readonly source_id: string;
	/** One key, one message to one address, for ever. */
	readonly key: string;
	readonly recipient_kind: "customer" | "owner";
}

/** A candidate as it stands now. */
export interface Loaded {
	readonly contact_id: string | null;
	readonly channel: MessageChannel;
	/** Kept on the row even when the verdict refuses it. */
	readonly address: string;
	readonly body: string;
	readonly subject?: string;
	readonly facts: DeliveryFacts;
	/** What the written-draft check found in it (D-179), where that is why it does not go. */
	readonly flags?: readonly DraftFlag[];
}

/** The oldest moment a source row may be from; undefined: none may. */
export function floorOf(
	settings: DeliverySettings,
	now: Date,
): Date | undefined {
	if (settings.since === undefined) return undefined;
	return new Date(
		Math.max(settings.since.getTime(), now.getTime() - settings.max_age_ms),
	);
}
