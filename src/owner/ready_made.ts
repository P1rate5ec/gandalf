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

const OUTGOING = [
	"outgoing_list",
	"outgoing_release",
	"outgoing_drop",
	"document_sent_myself",
];

export const READY_MADE: readonly SpecialistInput[] = [
	{
		name: "front-desk",
		purpose:
			"Calls, contacts, leads, tasks, appointments, alerts, consent, message drafts, and what the assistant did.",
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
		purpose:
			"A job's start, progress and end, missed visits, holds, and the record that an estimate or a quote the owner wrote elsewhere was sent. It writes no estimate: office does.",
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
		name: "office",
		purpose:
			"The price book, estimates from draft to job, and the messages that wait for the owner's release.",
		instructions:
			"Never a price of your own: from the price book or the owner's own words, else ask. A document put in the outbox is not sent until the owner releases it; say so.",
		tools: [
			"search_contacts",
			"search_leads",
			"price_book_search",
			"price_book_set_item",
			"price_book_use_item",
			"price_book_check_file",
			"price_book_import_file",
			"estimate_draft",
			"estimate_revise",
			"estimates_list",
			"estimate_get",
			"estimate_step",
			"estimate_send",
			"estimate_open_job",
			...OUTGOING,
		],
	},
	{
		name: "office-billing",
		purpose:
			"Change orders, invoices, deposits, payments, and who owes what. office releases what it puts in the outbox.",
		instructions:
			"Find the job or the invoice first. Never a price of your own. A payment is only what the owner says came in. A document put in the outbox is not sent until the owner releases it; say so.",
		tools: [
			"search_contacts",
			"jobs_list",
			"job_get",
			"price_book_search",
			"change_order_draft",
			"change_order_get",
			"change_order_step",
			"change_order_send",
			"invoices_list",
			"invoice_get",
			"invoice_draft",
			"invoice_draft_job",
			"invoice_draft_deposit",
			"invoice_issue",
			"invoice_void",
			"invoice_dispute",
			"payment_record",
			"payment_take_back",
			"money_view",
		],
	},
	{
		// Lane payments (D-181): its own desk, since office-billing holds the most tools it may.
		name: "pay-links",
		purpose:
			"Online pay links for issued invoices: a hosted payment page for what is still owed, and the message carrying it. office releases what it puts in the outbox.",
		instructions:
			"Find the invoice first and copy its number, total and balance exactly as invoice_get gave them. The amount is never yours to choose. Never ask for, take or repeat a card number: the customer types it on the payment page only. The message is not sent until the owner releases it; say so.",
		tools: ["invoices_list", "invoice_get", "invoice_pay_link"],
	},
	{
		name: "office-supplies",
		purpose:
			"Suppliers and what they said, purchase requests, deliveries, job photos, and the messages that wait for the owner's release.",
		instructions:
			"A purchase request asks for a quote; it orders nothing. Keep a supplier's words as they are. What a supplier said changes no price.",
		tools: [
			"jobs_list",
			"job_get",
			"suppliers_list",
			"supplier_get",
			"supplier_save",
			"purchase_request_draft",
			"purchase_request_send",
			"purchase_request_close",
			"supplier_words_record",
			"supplier_words_settle",
			"delivery_plan",
			"delivery_change",
			"job_photos_list",
			"job_photo_describe",
			"job_photo_remove",
			...OUTGOING,
		],
	},
	{
		name: "resale",
		purpose:
			"Selling goods: buyers' messages and offers, agreements, holds and orders, handovers, sales, returns, listings, and the messages that wait for the owner's release.",
		instructions:
			"Take in a buyer's words exactly. Never a price of your own: an agreement is at the price the owner said. A reply in the outbox is not sent until the owner releases it.",
		tools: [
			"search_contacts",
			"resale_desk",
			"resale_find",
			"inquiry_record",
			"agreement_propose",
			"request_step",
			"handover_book",
			"sale_record",
			"return_record",
			"listing_draft",
			"listing_step",
			...OUTGOING,
		],
	},
	{
		name: "resale-stock",
		purpose:
			"Goods coming in: buy leads, buying limits, purchases, intake and its photos, the catalogue, counts and listings.",
		instructions:
			"What a photo's description says is a proposal, never a fact. Costs, prices and counts are only what the owner said.",
		tools: [
			"search_contacts",
			"resale_desk",
			"resale_find",
			"stock_intake",
			"stock_photos",
			"stock_describe",
			"stock_confirm",
			"stock_change",
			"buy_lead",
			"buy_lead_step",
			"buying_limits",
			"purchase_record",
			"listing_draft",
			"listing_step",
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
	{
		name: "routines-desk",
		purpose:
			"Routines: what the owner wants done again and again on a schedule (every Monday at 8, every weekday at 4 PM, the 1st of every month), and their runs.",
		instructions:
			"Give the owner's sentence to read_routine_words first. If it answers with a question, ask the owner exactly that and read his answer the same way; never fill in a day or a time he did not say. Then save_routine with its to_save: the owner approves the read-back code wrote. To pause, resume, run now or delete, find the routine with list_routines.",
		tools: [
			"read_routine_words",
			"save_routine",
			"list_routines",
			"routine_history",
			"change_routine",
		],
	},
];

/** Puts the ready-made specialists in the stockpile; running it again changes nothing. */
export async function seedReadyMade(deps: ServiceDeps): Promise<void> {
	for (const one of READY_MADE) await createSpecialist(deps, one);
}
