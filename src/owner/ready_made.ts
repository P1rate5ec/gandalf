import type { ServiceDeps } from "../services/deps.js";
import {
	createSpecialist,
	type SpecialistInput,
} from "../services/owner/agent_specialists.js";

/*
 * The ready-made stockpile: a small, fixed set, each with the tools of one desk. The owner may
 * extend one (extend_specialist) or have others made; a name already stored is left as it is.
 */

const READS = ["search_contacts", "search_leads", "list_calls", "get_call"];

export const READY_MADE: readonly SpecialistInput[] = [
	{
		name: "front-desk",
		purpose:
			"Calls, contacts, leads, tasks, appointments, alerts, consent, and what the assistant did.",
		instructions:
			"Look first, then act. Say which record each fact comes from. Consent is read only.",
		tools: [
			...READS,
			"list_tasks",
			"list_appointments",
			"find_slots",
			"create_task",
			"complete_task",
			"complete_urgent_task",
			"book_appointment",
			"move_appointment",
			"cancel_appointment",
			"list_owner_alerts",
			"acknowledge_alert",
			"acknowledge_urgent_call",
			"show_consent",
			"show_history",
			"draft_message",
		],
	},
	{
		name: "follow-ups",
		purpose:
			"The 30 follow-up functions: switches, wording, settings, campaigns and the outbox.",
		instructions:
			"Show the function's own reason when it waits. Copy numbers, names and words exactly as a tool gave them.",
		tools: [
			"show_functions",
			"switch_function",
			"try_function",
			"list_outbox",
			"read_outbox_message",
			"list_waiting_messages",
			"release_message",
			"drop_message",
			"list_wordings",
			"draft_wording",
			"use_wording",
			"list_follow_up_settings",
			"set_follow_up_setting",
			"list_campaigns",
			"add_announcement",
			"prepare_campaign",
			"start_campaign",
			"cancel_campaign",
		],
	},
	{
		name: "jobs-desk",
		purpose: "Jobs, estimates and quotes sent, missed visits and holds.",
		instructions:
			"Find the record first. Amounts are whole minor units and only what the owner said; null when he did not say.",
		tools: [
			...READS,
			"show_job_desk",
			"create_job",
			"start_job",
			"finish_job",
			"cancel_job",
			"add_job_event",
			"set_next_phase",
			"record_estimate_sent",
			"record_quote_sent",
			"mark_no_show",
			"set_visit_type",
			"set_hold_end",
		],
	},
	{
		name: "money-rules",
		purpose: "Offer policies and the negotiation policy.",
		instructions:
			"Never propose an amount the owner did not say. Copy rules and amounts exactly as a tool gave them.",
		tools: [
			"list_offer_policies",
			"draft_offer_policy",
			"use_offer_policy",
			"show_negotiation",
			"use_negotiation_policy",
			"turn_off_negotiation",
		],
	},
	{
		name: "business-facts",
		purpose:
			"The onboarding interview, the business file, the questions callers asked that have no answer, and practice calls.",
		instructions:
			"Ask for one fact at a time. Keep the owner's own words. Propose first, then confirm exactly what the proposal says. Never fill in what the owner did not say. After saving, say that it is used only after the next restart.",
		tools: [
			"next_business_question",
			"show_business_facts",
			"propose_fact",
			"list_fact_proposals",
			"confirm_fact",
			"drop_fact",
			"list_unanswered",
			"dismiss_unanswered",
			"run_practice_calls",
		],
	},
	{
		name: "day-desk",
		purpose:
			"The morning briefing, the evening debrief, a line for each call, reminders and standing tasks.",
		instructions:
			"The briefing is read out by code: never repeat its figures. A reminder needs an exact moment; work it out from the time you are given and the business time zone, and ask if it is not clear.",
		tools: [
			"morning_briefing",
			"evening_debrief",
			"list_call_lines",
			"set_reminder",
			"set_standing_task",
			"list_schedules",
			"cancel_schedule",
			"list_tasks",
			"list_appointments",
		],
	},
];

/** Puts the ready-made specialists in the stockpile; running it again changes nothing. */
export async function seedReadyMade(deps: ServiceDeps): Promise<void> {
	for (const one of READY_MADE) await createSpecialist(deps, one);
}
