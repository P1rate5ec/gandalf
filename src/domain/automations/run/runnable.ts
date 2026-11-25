/*
 * Which registry triggers run on this machine (a candidate builder exists in
 * src/services/follow_ups/) and which do not, each with a one-line reason. A test counts
 * the registry against the two lists, so no trigger is silently missing.
 */

export const RUNNABLE_TRIGGERS = Object.freeze([
	/* First: an emergency is never behind a reminder. */
	"owner_alert",
	"first_reply_written",
	"missed_call",
	"job_event_sendable",
	"reminder_before_visit",
	"reminder_other_appointment_types",
	"no_show_rebook",
	"new_lead_not_reached",
	"estimate_day_2_5_10",
	"product_quote_day_2_5_10",
	"hold_about_to_lapse",
	"hold_not_gone_ahead",
	"review_after_completion",
	"check_in_after_completion",
	"warranty_check",
	"second_phase_mentioned",
	"yearly_maintenance",
	"referral_after_job",
	"announcement_run",
	"pre_season",
	"past_customer_inactive",
	"cold_lead_30_60_90",
	"lapsed_buyer",
	"job_anniversary",
	"repeat_customer_offer",
	/* Outside the 30 (EXTRA_ITEMS): its own switch, the owner's yes to each one. */
	"invoice_due",
] as const);
export type RunnableTrigger = (typeof RUNNABLE_TRIGGERS)[number];

const ON_THE_CALL =
	"inbound: handled while the caller is on the line, the engine sends nothing for it";

export const NOT_RUNNABLE = Object.freeze({
	cancel_request_on_call: `${ON_THE_CALL}; 14's follow-up is the owner task of follow_up_tasks.ts`,
	call_after_hours: ON_THE_CALL,
	booking_after_hours: ON_THE_CALL,
	call_forwarded_busy_or_no_answer: ON_THE_CALL,
	first_reply_call: ON_THE_CALL,
	intake_on_call: ON_THE_CALL,
	booking_on_call: ON_THE_CALL,
	emergency_screen: `${ON_THE_CALL}; its alert is owner_alert`,
} as const satisfies Readonly<Record<string, string>>);

/** Campaign triggers: an audience is prepared as a run and sent only if he approves it (E-05). */
export const CAMPAIGN_TRIGGERS = Object.freeze([
	"announcement_run",
	"pre_season",
	"past_customer_inactive",
	"cold_lead_30_60_90",
	"lapsed_buyer",
	"job_anniversary",
] as const satisfies readonly RunnableTrigger[]);
export type CampaignTrigger = (typeof CAMPAIGN_TRIGGERS)[number];

/** Tier-4 triggers and the offer policy each must come from (E-06). */
export const OFFER_TRIGGERS = Object.freeze({
	referral_after_job: "referral_reward",
	repeat_customer_offer: "repeat_customer",
} as const satisfies Partial<Record<RunnableTrigger, string>>);

/** States what an issued invoice says: the invoice itself is what the owner approved. */
export const INVOICE_TRIGGER = "invoice_due" satisfies RunnableTrigger;

export function isRunnableTrigger(value: unknown): value is RunnableTrigger {
	return (RUNNABLE_TRIGGERS as readonly unknown[]).includes(value);
}

export function isCampaignTrigger(value: unknown): value is CampaignTrigger {
	return (CAMPAIGN_TRIGGERS as readonly unknown[]).includes(value);
}

export type OfferKind = (typeof OFFER_TRIGGERS)[keyof typeof OFFER_TRIGGERS];

export function offerKindOf(triggerId: string): OfferKind | undefined {
	return Object.hasOwn(OFFER_TRIGGERS, triggerId)
		? OFFER_TRIGGERS[triggerId as keyof typeof OFFER_TRIGGERS]
		: undefined;
}
