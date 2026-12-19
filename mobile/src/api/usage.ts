// Usage (contract section "usage", lane settler, D-184): this month's calls, messages and the
// assistant's model use, and the call caps' headroom over the last 24 hours. Every figure is the
// computer's count; the phone adds nothing up. A figure the computer does not record is null.

export type CapUse = {
	key: "max_calls_per_day" | "max_calls_per_number_per_day" | "max_withheld_calls_per_day" | "max_web_chats_per_day";
	label: string;
	used: number;
	limit: number;
	pct: number;
	warn: boolean;
};

export type Usage = {
	month: { key: string; starts_at: string; ends_at: string };
	timezone: string;
	calls: { handled: number; simulated: number; web_chats: number };
	messages_sent: number;
	model: {
		assistant: { turns: number; input_tokens: number; output_tokens: number };
		receptionist_tokens: number | null;
		spend: { currency: string; minor: number } | null;
	};
	caps: CapUse[];
	warn_at_pct: number;
	/** Set when a cap is at or over `warn_at_pct` of its limit; shown on Today. */
	warning: string | null;
	as_of: string;
};

/** The one tap after an acceptance (FL-273): never done for the owner. */
export type LeadWonSuggestion = { kind: "mark_lead_won"; lead_id: string; title: string; detail: string };

export type UsageApi = {
	usage(): Promise<Usage>;
	/** Marks the lead of an accepted estimate won, as the owner. */
	markLeadWon(estimateId: string): Promise<{ lead_id: string; status: "won" }>;
};
