import type { RunnableTrigger } from "../../domain/automations/run/runnable.js";
import {
	firstReplyWritten,
	jobEventSendable,
	missedCall,
	ownerAlert,
} from "./builders_calls.js";
import {
	estimateDays,
	holdAboutToLapse,
	holdNotGoneAhead,
	productQuoteDays,
} from "./builders_quotes.js";
import { reviewAfterCompletion } from "./builders_reviews.js";
import {
	newLeadNotReached,
	noShowRebook,
	reminderBeforeVisit,
	reminderOtherTypes,
} from "./builders_visits.js";
import type { Builder } from "./drafts.js";

/** Not built in this slice: no candidates, so nothing is queued for it. */
const none: Builder = { needs: [], drafts: async () => [] };

/** One candidate builder per runnable trigger (runnable.ts; the compiler checks the set). */
export const BUILDERS: Readonly<Record<RunnableTrigger, Builder>> =
	Object.freeze({
		owner_alert: ownerAlert,
		first_reply_written: firstReplyWritten,
		missed_call: missedCall,
		job_event_sendable: jobEventSendable,
		reminder_before_visit: reminderBeforeVisit,
		reminder_other_appointment_types: reminderOtherTypes,
		no_show_rebook: noShowRebook,
		new_lead_not_reached: newLeadNotReached,
		estimate_day_2_5_10: estimateDays,
		product_quote_day_2_5_10: productQuoteDays,
		hold_about_to_lapse: holdAboutToLapse,
		hold_not_gone_ahead: holdNotGoneAhead,
		review_after_completion: reviewAfterCompletion,
		check_in_after_completion: none,
		warranty_check: none,
		second_phase_mentioned: none,
		yearly_maintenance: none,
		referral_after_job: none,
		announcement_run: none,
		pre_season: none,
		past_customer_inactive: none,
		cold_lead_30_60_90: none,
		lapsed_buyer: none,
		job_anniversary: none,
		repeat_customer_offer: none,
	});
