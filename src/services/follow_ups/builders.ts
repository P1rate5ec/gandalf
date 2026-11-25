import type { RunnableTrigger } from "../../domain/automations/run/runnable.js";
import {
	firstReplyWritten,
	jobEventSendable,
	missedCall,
	ownerAlert,
} from "./builders_calls.js";
import { campaign } from "./builders_campaigns.js";
import { invoiceDue } from "./builders_invoices.js";
import {
	checkIn,
	secondPhase,
	warrantyCheck,
	yearlyMaintenance,
} from "./builders_jobs.js";
import { referralAfterJob, repeatCustomerOffer } from "./builders_offers.js";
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
		check_in_after_completion: checkIn,
		warranty_check: warrantyCheck,
		second_phase_mentioned: secondPhase,
		yearly_maintenance: yearlyMaintenance,
		referral_after_job: referralAfterJob,
		announcement_run: campaign("announcement_run"),
		pre_season: campaign("pre_season"),
		past_customer_inactive: campaign("past_customer_inactive"),
		cold_lead_30_60_90: campaign("cold_lead_30_60_90"),
		lapsed_buyer: campaign("lapsed_buyer"),
		job_anniversary: campaign("job_anniversary"),
		repeat_customer_offer: repeatCustomerOffer,
		invoice_due: invoiceDue,
	});
