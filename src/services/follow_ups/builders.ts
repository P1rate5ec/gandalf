import type { RunnableTrigger } from "../../domain/automations/run/runnable.js";
import { reviewAfterCompletion } from "./builders_reviews.js";
import type { Builder } from "./drafts.js";

/** Not built in this slice: no candidates, so nothing is queued for it. */
const none: Builder = { needs: [], drafts: async () => [] };

/** One candidate builder per runnable trigger (runnable.ts; the compiler checks the set). */
export const BUILDERS: Readonly<Record<RunnableTrigger, Builder>> =
	Object.freeze({
		owner_alert: none,
		first_reply_written: none,
		missed_call: none,
		job_event_sendable: none,
		reminder_before_visit: none,
		reminder_other_appointment_types: none,
		no_show_rebook: none,
		new_lead_not_reached: none,
		estimate_day_2_5_10: none,
		product_quote_day_2_5_10: none,
		hold_about_to_lapse: none,
		hold_not_gone_ahead: none,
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
