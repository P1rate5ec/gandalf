import {
	COMPLAINT_OPEN,
	engineSwitch,
	inConfig,
	inDb,
	JOB_RECORD,
	MARKETING_CONSENT,
	missing,
	OUTBOUND_BASE,
	SERVICES_CATALOGUE,
	setting,
	switchNeed,
} from "./needs.js";
import type { AutomationFunction, ExtraItem, Trigger } from "./schema.js";

/*
 * The owner's 30 automation functions as data (council 2026-11-15, D-050, step 3).
 * Source: docs/superpowers/plans/2026-11-14-automation-functions-plan.md (the placement)
 * and the council's refinements, each marked for Bobby to check. Nothing here is switched
 * on, scheduled or sent. The follow-up engine that acts on it (src/services/follow_ups/,
 * src/domain/automations/run/) runs in simulation only; each entry's status claims no more
 * (docs/superpowers/specs/2026-11-15-follow-up-engine-and-job-record.md).
 *
 * Triggers: a trigger runs only when the switch of a function that lists it is on, and it
 * carries its own stops and caps. Only functions whose trigger is identical list the same
 * trigger object (one idempotency key per trigger id): 1 and 26; 2 and 24; 3, 9, 20 and
 * 28; 7 and 29.
 */

/** Builds serving the 30 (plan section 5 merge list), plus the extra item's own build. */
export const BUILDS = {
	receptionist_answering:
		"The receptionist answering a call in three situations (6, 21, 30)",
	missed_call_text_back:
		"One text after a missed or dropped call, with an optional booking link (1, 26)",
	appointment_reminders:
		"Reminders for every appointment type and the no-show rebook (2, 13, 24)",
	quote_and_hold_follow_up:
		"Follow-up of a sent estimate (8), a product quote (27), and a product hold not gone ahead or about to lapse (12)",
	review_request: "One review request per completed job (3, 9, 20, 28)",
	reactivation:
		"Past customers, cold leads and lapsed buyers after configured thresholds (5, 11)",
	seasonal_outreach: "Pre-season messages to past customers (7, 29)",
	first_reply_to_inquiry:
		"An immediate first reply on every inquiry channel (16)",
	lead_follow_up: "A new lead not booked or reached (4)",
	emergency_routing:
		"Emergency screen, urgent task, owner alert and transfer (10)",
	cancellation_save:
		"A request to move a visit before a cancellation is taken, and the owner alerted (14)",
	referral_request: "A referral request after a completed job (15)",
	consultation_booking:
		"Booking an estimate visit or a call with the owner (17)",
	job_status_updates: "Proactive job status updates (18)",
	intake_qualification: "Lead intake and qualification on the call (19)",
	post_job_check_in:
		"Check-in, warranty check, second phase and yearly maintenance after a finished job (22)",
	job_anniversary:
		"A job-anniversary message, and a repeat-customer offer only from an owner policy (23)",
	service_announcement:
		"A one-off announcement of a new service or product line (25)",
	invoice_reminders:
		"Invoice reminders (outside the 30; design section 6, phase 4)",
} as const;

const SRC_CHAIR =
	"council 2026-11-15, chairman's answer (docs/council/2026-11-15-direction/README.md)";
const SRC_A = "council 2026-11-15, response A, section 4";
const SRC_B = "council 2026-11-15, response B, section 4";
const SRC_C = "council 2026-11-15, response C, section 4";
const SRC_REVIEW =
	"independent review of the registry, fix round 1 (2026-11-16)";
const SRC_REVIEW_2 =
	"independent re-review of the registry, fix round 2 (2026-11-16)";

const OUTBOUND_STOPS = [
	"stop_keyword",
	"opt_out",
	"invalid_number_or_bounce",
	"contact_deleted",
] as const;

type Stops = Trigger["stop_conditions"];
type Caps = Trigger["caps"];

const provable = (needs_owner: string) => ({
	logic: true,
	live: false,
	needs_owner,
});

/** An outbound trigger on an approved template: tier 1 unless overridden (spec tier ruling). */
const outbound = (
	id: string,
	entity: string,
	condition: string,
	exclusions: string[],
	stop_conditions: Stops,
	caps: Caps,
	overrides: Partial<Trigger> = {},
): Trigger => ({
	id,
	entity,
	condition,
	exclusions,
	tier: 1,
	offer: "none",
	states_money: "none",
	owner_approval: "approved_template_and_cadence",
	stop_conditions,
	caps,
	...overrides,
});

const INBOUND_CAPS: Caps = {
	per_contact_per_day: null,
	max_sends_per_trigger: null,
	per_trigger_per_day: null,
	quiet_hours: "not_applicable",
	note: "Inbound only; the K1 call caps apply: limits.max_calls_per_number_per_day 20, limits.max_calls_per_day 500 (Q-42)",
};

/** A trigger inside an inbound call: the tier of the tool the call uses. */
const inbound = (
	id: string,
	condition: string,
	exclusions: string[],
	tier: Trigger["tier"],
	stop_conditions: Stops = ["call_ended", "call_limit_reached"],
): Trigger => ({
	id,
	entity: "inbound call",
	condition,
	exclusions,
	tier,
	offer: "none",
	states_money: "none",
	owner_approval: "inbound_tool_tiers_apply",
	stop_conditions,
	caps: INBOUND_CAPS,
});

/** One message per contact per day, one per trigger instance, recipient's quiet hours. */
const once = (note?: string): Caps =>
	note === undefined
		? {
				per_contact_per_day: 1,
				max_sends_per_trigger: 1,
				per_trigger_per_day: null,
				quiet_hours: "recipient_local",
			}
		: {
				per_contact_per_day: 1,
				max_sends_per_trigger: 1,
				per_trigger_per_day: null,
				quiet_hours: "recipient_local",
				note,
			};

const upTo = (max: number, note: string): Caps => ({
	per_contact_per_day: 1,
	max_sends_per_trigger: max,
	per_trigger_per_day: null,
	quiet_hours: "recipient_local",
	note,
});

const DELIVERY_NEEDS_OWNER =
	"Real delivery: a messaging account, a registered sending number, approved templates and the consent wording, all his (invariant 8)";

const VOICE_NEEDS_OWNER =
	"A real call: a voice account, a test number and, for the client's line, the forwarding change, all his (invariant 8)";

const SMS_SERVICE_RECORD =
	"consent_records kind 'sms' with status 'given' for this contact, and no opt-out for the number. The kind exists; the number it covers and any withdrawal are missing";

const MARKETING_RECORD =
	"A marketing consent record for this contact and channel, and no opt-out. consent_records has no marketing kind, no source and no withdrawal today";

const LEGAL_TEXTING = {
	question:
		"Which consent a business text needs in the client's jurisdiction, and what it must say to identify the sender and offer STOP (Q-18, Q-21)",
	status: "open_for_counsel",
} as const;

const LEGAL_MARKETING = {
	question:
		"The consent basis for marketing messages to past customers and leads in the client's jurisdiction, and quiet-hour rules by the recipient's local time (Q-18, Q-38)",
	status: "open_for_counsel",
} as const;

const LEGAL_CALLS = {
	question:
		"AI disclosure and call-recording rules for inbound calls in the client's jurisdiction (Q-18, Q-19, Q-20)",
	status: "open_for_counsel",
} as const;

const OTHER_FOLLOW_UP_ACTIVE =
	"another follow-up for that contact is active (a message of 4, 8, 12, 24 or 27 queued, or its sequence not finished)";

const CAMPAIGN_STOPS: Stops = [
	"reply",
	"declined",
	"complaint_open",
	"sequence_finished",
	...OUTBOUND_STOPS,
];

// ---------------------------------------------------------------- shared (identical) triggers

const T_MISSED_CALL = outbound(
	"missed_call",
	"call",
	"calls.direction = 'inbound' AND calls.from_e164 IS NOT NULL AND calls.ended_at IS NOT NULL AND (the carrier reported the call unanswered OR (calls.end_reason IN ('caller_hangup', 'provider_failure', 'internal_failure') AND no leads row has leads.call_id = calls.id AND no tasks row has tasks.call_id = calls.id)); queued once, a configured number of minutes after calls.ended_at",
	[
		"the number got a text from this trigger in the 24 hours before",
		"calls.urgent = true (the urgent task covers it; whether a text also goes is for the spec)",
		"opt-out, erased contact, a number that cannot take texts",
	],
	[
		"reply",
		"booked",
		"inbound_contact",
		"sequence_finished",
		...OUTBOUND_STOPS,
	],
	once(
		"One text per number per day for 1 and 26 together (one shared trigger)",
	),
);

const T_NO_SHOW_REBOOK = outbound(
	"no_show_rebook",
	"appointment",
	"appointments.status = 'no_show' AND the owner's no-show mark (its audit event) is at least the configured wait before now AND no later appointments row for the same contact_id with status 'booked' AND no rebook message sent for this appointment",
	[
		"the contact booked again, called or replied since the missed visit",
		"opt-out, erased contact, open complaint",
	],
	[
		"reply",
		"booked",
		"declined",
		"inbound_contact",
		"complaint_open",
		"sequence_finished",
		...OUTBOUND_STOPS,
	],
	once("One rebook message per missed visit, for 2 and 24 together"),
);

const REVIEW_RULE =
	"Sent to every customer whose job completed or who bought from the resale desk, never only to those expected to be pleased; nothing is offered in exchange (plan section 2, E). No request while a complaint is open";

const T_REVIEW = outbound(
	"review_after_completion",
	"job",
	"jobs.status = 'completed' AND jobs.completed_at <= now() - the configured wait AND no review request already queued or sent for this job; or the same for a recorded sale (stock_sales.sold_at) to a known buyer",
	[
		"an open complaint on the contact or job",
		"any unit of the sale came back (stock_returns)",
		"jobs.contact_id has no phone or email that can receive it",
		"opt-out, erased contact",
	],
	[
		"reply",
		"complaint_open",
		"job_cancelled",
		"sequence_finished",
		...OUTBOUND_STOPS,
	],
	once(
		`One request per job, and per sale, across 3, 9, 20 and 28 (one shared trigger). ${REVIEW_RULE}`,
	),
	{ also_entities: ["sale"] },
);

const T_SEASONAL = outbound(
	"pre_season",
	"contact",
	"On the configured date before each configured season (business timezone), the audience is contacts with a completed job (jobs) whose service is linked to that season, with marketing consent; one message per contact per season per year; sends only after the owner approves the run",
	[
		"an open job or appointment",
		"no marketing consent, opt-out, erased contact",
		"open complaint",
	],
	CAMPAIGN_STOPS,
	once(
		"One per contact per season, for 7 and 29 together; each run approved by him",
	),
	{ owner_approval: "each_run" },
);

// ---------------------------------------------------------------- the review entries

const reviewEntry = (
	number: number,
	owner_name: string,
	description: string,
	key: string,
	scenario: string,
): AutomationFunction => ({
	number,
	owner_name,
	description,
	build: "review_request",
	phase: "4a",
	owner_of_done: "4a",
	also_touches: ["3"],
	status: "built",
	status_note:
		"Built and tested in simulation only (PGlite, fakes): one review request per job the owner marked complete (owner_jobs.ts markJobComplete), after the wait he sets, with the link he sets; an open complaint blocks it. Nothing is sent; no real carrier, receipt or reply.",
	code: [
		"src/services/follow_ups/builders_reviews.ts",
		"src/services/follow_ups/owner_jobs.ts",
	],
	triggers: [T_REVIEW],
	needs: [
		...JOB_RECORD,
		COMPLAINT_OPEN,
		setting("review", "review platform and link (Q-35)", "review_link"),
		setting("review", "the wait after a completed job", "review_wait_minutes"),
		...OUTBOUND_BASE,
		engineSwitch(key),
	],
	channels: ["text", "email"],
	tier: 1,
	tier_reason:
		"An approved template to the contact on the job; it changes no record and offers nothing",
	reply_tier: 1,
	reply_handling:
		"A reply is captured as a message for the owner; a complaint in it opens the complaint stop",
	consent: { basis: "service_message", record: SMS_SERVICE_RECORD },
	legal_notes: [
		LEGAL_TEXTING,
		{
			question:
				"Whether a review request is a service message or marketing in the client's jurisdiction, and the review platform's own rules on asking for reviews",
			status: "open_for_counsel",
		},
	],
	switch: {
		key,
		default: false,
		note: "3, 9, 20 and 28 share one identical trigger: it runs when any of their switches is on and sends once per job. The review link comes from configuration (Q-35), never from a switch",
	},
	dry_run_output:
		"Each completed job that would get a request: job id, masked contact, completion date, channel, template id and link source; each job skipped with its reason (complaint open, already asked, no consent, opt-out)",
	proofs: [
		{
			scenario,
			exists: false,
			proves:
				"A job marked complete gets exactly one request after the wait; an open complaint blocks it; a re-run sends nothing twice",
			phase: "4a",
		},
	],
	provable_without_owner: provable(
		`${DELIVERY_NEEDS_OWNER}; and the review link (Q-35)`,
	),
	open_for_owner: [
		{
			question:
				"The review platform and link; is every customer asked after a completed job",
			default_meanwhile: "No review request is sent",
			ref: "Q-35",
		},
	],
	refinements: [],
});

const SHARED_REBOOK_REFINEMENT = {
	change:
		"2 and 24 share one no-show rebook trigger: switching 24 off does not stop rebook messages while 2 is on (the trigger runs under either switch), although the plan calls 24 'its own switch'",
	source: SRC_REVIEW_2,
	for_bobby_to_check: true,
} as const;

export const AUTOMATION_FUNCTIONS: readonly AutomationFunction[] = [
	// ---------------------------------------------------------------- B. Missed-call text-back
	{
		number: 1,
		owner_name: "Missed call text-back",
		description:
			"A call that was not answered, or dropped before a need was captured, gets one text inviting a reply or a call back",
		build: "missed_call_text_back",
		phase: "K2",
		owner_of_done: "K2",
		also_touches: [],
		status: "partly_built",
		status_note:
			"Partly built, tested in simulation only (PGlite, fakes): a call that ends with the caller hanging up before a need was captured gets one text (trigger missed_call, builders_calls.ts). A call nobody answered never reaches the system (calls.end_reason has no 'not_answered'). Nothing is sent; no real carrier, receipt or reply.",
		code: [
			"src/services/follow_ups/builders_calls.ts",
			"src/adapters/messaging/port.ts",
			"src/adapters/messaging/disabled.ts",
		],
		triggers: [T_MISSED_CALL],
		needs: [
			inDb("call", "direction", "calls.direction"),
			inDb("call", "caller number", "calls.from_e164"),
			inDb("call", "end", "calls.ended_at"),
			inDb("call", "end reason", "calls.end_reason", "caller_hangup"),
			inDb("call", "urgent mark", "calls.urgent"),
			inDb("lead", "call it came from", "leads.call_id"),
			inDb("task", "call it came from", "tasks.call_id"),
			missing(
				"db",
				"call",
				"an unanswered call reported by the carrier",
				"calls.end_reason",
				{
					value: "not_answered",
					note: "an unanswered call never reaches the receptionist today, so no calls row exists for it",
				},
			),
			...OUTBOUND_BASE,
			engineSwitch("automations.f01_missed_call_text_back.enabled"),
		],
		channels: ["text"],
		tier: 1,
		tier_reason:
			"One text on an approved template to the number that has just called; it changes no record and offers nothing",
		reply_tier: 2,
		reply_handling:
			"A reply opens a text conversation with the same kernel; a booking in it is tier 2 behind the read-back",
		consent: {
			basis: "transactional_reply",
			record:
				"consent_records kind 'sms' for the caller's number, or the rule counsel gives for texting back a number that called. Today a consent record needs a contact and is written only when a caller asks for a text on the call",
		},
		legal_notes: [
			LEGAL_TEXTING,
			{
				question:
					"Whether a business may text back a number that called it when no consent to texts is recorded",
				status: "open_for_counsel",
			},
		],
		switch: {
			key: "automations.f01_missed_call_text_back.enabled",
			default: false,
			note: "1 and 26 share one identical trigger: it runs when either switch is on; the link is included only when 26 is on and a link is configured",
		},
		dry_run_output:
			"Each call that would be texted: call id, masked number, end reason, template id, planned send time after quiet hours, the consent record or rule relied on; each call skipped with its reason (texted today, opt-out, urgent, no number)",
		proofs: [
			{
				scenario: "auto_f01_missed_call_text_back",
				exists: false,
				proves:
					"An unanswered or dropped call with nothing captured gets one text; a second missed call that day gets none; STOP ends all texts to the number",
				phase: "K2",
			},
		],
		provable_without_owner: provable(DELIVERY_NEEDS_OWNER),
		open_for_owner: [
			{
				question: "Consent basis for confirmation texts",
				default_meanwhile:
					"Sending is disabled until a provider and consent wording are approved",
				ref: "Q-21",
			},
			{
				question: "May the agent send texts on his behalf, to whom, when",
				default_meanwhile: "No outbound texts",
				ref: "Q-32",
			},
			{
				question:
					"How many minutes after a missed call the text goes, and who starts carrier registration of the sending number (it takes days to weeks)",
				default_meanwhile: "No text is sent",
				proposed_new: true,
			},
		],
		refinements: [
			{
				change:
					"The trigger is made precise (unanswered, or ended with no lead or task captured); one text per number per day; it stops on any reply or STOP",
				source: `${SRC_A}; ${SRC_CHAIR}`,
				for_bobby_to_check: true,
			},
		],
	},
	{
		number: 26,
		owner_name: "Missed call text-back with booking link",
		description:
			"The same text as 1, carrying a link to book; until a booking page exists, the text invites a reply and the conversation books by text",
		build: "missed_call_text_back",
		phase: "K2",
		owner_of_done: "K2",
		also_touches: ["6"],
		status: "partly_built",
		status_note:
			"As 1 (partly built: a call nobody answered never reaches the system); the website has a booking page opened by an expiring link, and the missed-call builder supplies that link (booking_link) where website.address and SITE_LINK_SECRET are set. Simulated only: nothing sends",
		code: [
			"src/http/site/routes_booking.ts",
			"src/services/website/booking_links.ts",
			"src/services/follow_ups/builders_calls.ts",
		],
		triggers: [T_MISSED_CALL],
		needs: [
			inDb("call", "caller number", "calls.from_e164"),
			inDb("call", "end", "calls.ended_at"),
			inConfig(
				"website",
				"the website's own address (Q-40); SITE_LINK_SECRET signs the link",
				"website.address",
			),
			inConfig("scheduling", "appointment types (Q-26)", "scheduling.types"),
			setting(
				"booking",
				"the owner's own booking link when the site has none",
				"booking_link",
			),
			missing(
				"db",
				"call",
				"an unanswered call reported by the carrier (shared with 1)",
				"calls.end_reason",
				{
					value: "not_answered",
					note: "an unanswered call never reaches the receptionist today, so no calls row exists for it",
				},
			),
			...OUTBOUND_BASE,
			engineSwitch("automations.f26_missed_call_booking_link.enabled"),
		],
		channels: ["text"],
		tier: 1,
		tier_reason:
			"As 1; a booking made in the reply conversation is a tier-2 tool with its own read-back",
		reply_tier: 2,
		reply_handling:
			"The reply conversation books through book_appointment behind the read-back",
		consent: { basis: "transactional_reply", record: "As 1" },
		legal_notes: [LEGAL_TEXTING],
		switch: {
			key: "automations.f26_missed_call_booking_link.enabled",
			default: false,
			note: "As 1: the shared trigger runs when either switch is on",
		},
		dry_run_output: "As 1, plus whether the link would be included and why",
		proofs: [
			{
				scenario: "auto_f26_text_back_books_by_reply",
				exists: false,
				proves:
					"With no link configured the text invites a reply and the reply conversation books through the read-back; with a link configured it is included; never two texts a day",
				phase: "K2",
			},
		],
		provable_without_owner: provable(
			`${DELIVERY_NEEDS_OWNER}; a booking page (Q-40)`,
		),
		open_for_owner: [
			{
				question: "Is there a booking page a text can link to",
				default_meanwhile: "No link; the text invites a reply or a call back",
				ref: "Q-40",
			},
		],
		refinements: [
			{
				change:
					"Booking by reply satisfies 26 before any website, so it is owned by K2; the link is an addition in phase 6. One text per number per day, stop on reply or STOP",
				source: `${SRC_C}; ${SRC_CHAIR}`,
				for_bobby_to_check: true,
			},
		],
	},
	// ---------------------------------------------------------------- C. Appointment lifecycle
	{
		number: 2,
		owner_name: "Appointment reminder + no-show rebook",
		description:
			"A reminder before a booked visit (confirm by reply; a request to move or cancel goes to the owner); after a visit the owner marked missed, one message offering to rebook",
		build: "appointment_reminders",
		phase: "4a",
		owner_of_done: "4a",
		also_touches: ["3"],
		status: "built",
		status_note:
			"Built and tested in simulation only (PGlite, fakes): a reminder before a booked visit at each offset the owner sets, and one rebook message after a visit the owner marked a no-show (owner_jobs.ts markNoShow). Nothing is sent; no real carrier, receipt or reply.",
		code: [
			"src/services/follow_ups/builders_visits.ts",
			"src/services/follow_ups/owner_jobs.ts",
		],
		triggers: [
			outbound(
				"reminder_before_visit",
				"appointment",
				"appointments.status = 'booked' AND the appointment's type is a site visit (an estimate visit) AND appointments.starts_at - now() <= the configured offset for that type AND no reminder sent for (appointment id, offset)",
				[
					"the appointment was moved (a later row has rescheduled_from_id = this id) or cancelled",
					"the offset falls in quiet hours: sent at the end of quiet hours if still before starts_at, else skipped",
					"opt-out, erased contact",
				],
				[
					"appointment_cancelled",
					"appointment_moved",
					"appointment_completed",
					"sequence_finished",
					...OUTBOUND_STOPS,
				],
				once("One reminder per appointment and offset"),
				{ states_money: "own_appointment_or_approved_quote" },
			),
			T_NO_SHOW_REBOOK,
		],
		needs: [
			inDb("appointment", "status", "appointments.status", "booked"),
			inDb("appointment", "missed", "appointments.status", "no_show"),
			inDb("appointment", "start", "appointments.starts_at"),
			inDb("appointment", "contact", "appointments.contact_id"),
			inDb("appointment", "moved from", "appointments.rescheduled_from_id"),
			inDb("appointment", "appointment type", "appointment_types.type"),
			setting(
				"reminder",
				"offsets before a visit, per appointment type (Q-36)",
				"reminder_offsets_minutes",
			),
			COMPLAINT_OPEN,
			...OUTBOUND_BASE,
			engineSwitch("automations.f02_appointment_reminder.enabled"),
		],
		channels: ["text", "owner_task"],
		tier: 1,
		tier_reason:
			"An approved template to the contact on record stating their own appointment time (tier 1)",
		reply_tier: 3,
		reply_handling:
			"A confirmation is recorded; a request to move or cancel is a change to an existing record (tier 3) and becomes an owner task; the automation never moves or cancels",
		consent: { basis: "service_message", record: SMS_SERVICE_RECORD },
		legal_notes: [LEGAL_TEXTING],
		switch: {
			key: "automations.f02_appointment_reminder.enabled",
			default: false,
			note: "Runs the visit reminder and the no-show rebook; the rebook trigger is shared with 24 and runs when either switch is on",
		},
		dry_run_output:
			"Each appointment that would get a reminder or a rebook message: appointment id, type, start in the business timezone, masked contact, planned send time; each skipped with its reason",
		proofs: [
			{
				scenario: "auto_f02_reminder_before_visit",
				exists: false,
				proves:
					"With the manual clock at the offset, one reminder is queued; a moved or cancelled visit gets none; a reply asking to cancel becomes an owner task and cancels nothing",
				phase: "4a",
			},
		],
		provable_without_owner: provable(DELIVERY_NEEDS_OWNER),
		open_for_owner: [
			{
				question:
					"How long before a visit a reminder goes out; who marks a visit as missed",
				default_meanwhile:
					"No reminder is sent; a visit is a no-show only when the owner marks it",
				ref: "Q-36",
			},
			{
				question:
					"What a reply to a reminder may do: only confirm, or also ask to move or cancel",
				default_meanwhile:
					"A confirmation is recorded; anything else becomes an owner task",
				proposed_new: true,
			},
		],
		refinements: [
			{
				change:
					"The plan's 'confirm, move or cancel by reply' becomes: a confirmation is recorded; a request to move or cancel becomes an owner task (tier 3), never done by the automation",
				source: `${SRC_A}; ${SRC_REVIEW}`,
				for_bobby_to_check: true,
			},
			{
				change:
					"2 reminds site visits (the estimate visit) and 13 every other appointment type, so no appointment is reminded twice",
				source: SRC_REVIEW,
				for_bobby_to_check: true,
			},
			SHARED_REBOOK_REFINEMENT,
		],
	},
	{
		number: 13,
		owner_name: "Class booking reminders",
		description:
			"There are no classes: a reminder for every configured appointment type other than the site visit of 2 (pickup, delivery slot, a call with the owner)",
		build: "appointment_reminders",
		phase: "4a",
		owner_of_done: "4a",
		also_touches: ["K1"],
		status: "built",
		status_note:
			"Built and tested in simulation only (PGlite, fakes): as 2, for every configured appointment type (scheduling.types); a visit's type is read from the front of appointments.purpose, which the booking writes, as there is no type column. Nothing is sent; no real carrier, receipt or reply.",
		code: ["src/services/follow_ups/builders_visits.ts"],
		triggers: [
			outbound(
				"reminder_other_appointment_types",
				"appointment",
				"appointments.status = 'booked' AND the appointment's type is configured with a reminder and is not a site visit AND appointments.starts_at - now() <= that type's offset AND no reminder sent for (appointment id, offset)",
				[
					"the appointment was moved or cancelled",
					"an appointment type with no reminder offset configured",
					"opt-out, erased contact",
				],
				[
					"appointment_cancelled",
					"appointment_moved",
					"appointment_completed",
					"sequence_finished",
					...OUTBOUND_STOPS,
				],
				once("One reminder per appointment and offset"),
				{ states_money: "own_appointment_or_approved_quote" },
			),
		],
		needs: [
			inDb("appointment", "status", "appointments.status", "booked"),
			inDb("appointment", "start", "appointments.starts_at"),
			inDb("appointment", "appointment type", "appointment_types.type"),
			inConfig("scheduling", "appointment types (Q-26)", "scheduling.types"),
			setting(
				"reminder",
				"offsets per appointment type (Q-36)",
				"reminder_offsets_minutes",
			),
			...OUTBOUND_BASE,
			engineSwitch("automations.f13_reminders_every_type.enabled"),
		],
		channels: ["text", "owner_task"],
		tier: 1,
		tier_reason: "As 2",
		reply_tier: 3,
		reply_handling: "As 2",
		consent: { basis: "service_message", record: SMS_SERVICE_RECORD },
		legal_notes: [LEGAL_TEXTING],
		switch: {
			key: "automations.f13_reminders_every_type.enabled",
			default: false,
		},
		dry_run_output: "As 2, grouped by appointment type",
		proofs: [
			{
				scenario: "auto_f13_reminder_per_appointment_type",
				exists: false,
				proves:
					"A pickup and a call with the owner get reminders at their own offsets; a type with no offset gets none; a site visit is left to 2",
				phase: "4a",
			},
		],
		provable_without_owner: provable(DELIVERY_NEEDS_OWNER),
		open_for_owner: [
			{
				question: "Appointment types, and which the agent may book by itself",
				default_meanwhile:
					"No types configured; booking requests go to the owner",
				ref: "Q-26",
			},
			{
				question: "Reminder timing; who marks a visit as missed",
				default_meanwhile: "No reminder is sent",
				ref: "Q-36",
			},
		],
		refinements: [
			{
				change:
					"As 2: a request to move or cancel by reply becomes an owner task (tier 3); 13 covers every type except the site visit 2 reminds",
				source: SRC_REVIEW,
				for_bobby_to_check: true,
			},
		],
	},
	{
		number: 24,
		owner_name: "No-show follow-up and rebooking",
		description:
			"After a visit the owner marked as missed, one message offering to rebook (the second half of 2, as its own switch)",
		build: "appointment_reminders",
		phase: "4a",
		owner_of_done: "4a",
		also_touches: ["3"],
		status: "built",
		status_note:
			"Built and tested in simulation only (PGlite, fakes): one rebook message after the wait, for a visit the owner marked a no-show (owner_jobs.ts markNoShow sets appointments.status 'no_show'; code never infers one), not once the contact has booked again or called. Nothing is sent; no real carrier, receipt or reply.",
		code: [
			"src/services/follow_ups/builders_visits.ts",
			"src/services/follow_ups/owner_jobs.ts",
		],
		triggers: [T_NO_SHOW_REBOOK],
		needs: [
			inDb(
				"appointment",
				"missed, as the owner marks it (owner_jobs.ts markNoShow)",
				"appointments.status",
				"no_show",
			),
			inDb("appointment", "contact", "appointments.contact_id"),
			inDb("appointment", "last change", "appointments.updated_at"),
			inDb("audit", "who changed it and when", "audit_events.action"),
			setting(
				"appointment",
				"the wait after a missed visit",
				"no_show_wait_minutes",
			),
			COMPLAINT_OPEN,
			...OUTBOUND_BASE,
			engineSwitch("automations.f24_no_show_rebook.enabled"),
		],
		channels: ["text"],
		tier: 1,
		tier_reason:
			"An approved template to the contact on record; it changes no record and offers nothing",
		reply_tier: 2,
		reply_handling:
			"The reply conversation rebooks through book_appointment behind the read-back (tier 2)",
		consent: { basis: "service_message", record: SMS_SERVICE_RECORD },
		legal_notes: [LEGAL_TEXTING],
		switch: {
			key: "automations.f24_no_show_rebook.enabled",
			default: false,
			note: "Shares 2's no-show trigger: it runs when 2's or 24's switch is on, once per missed visit",
		},
		dry_run_output:
			"Each missed visit that would get a rebook message: appointment id, type, who marked it and when, masked contact; each skipped with its reason (rebooked, replied, complaint)",
		proofs: [
			{
				scenario: "auto_f24_no_show_rebook_once",
				exists: false,
				proves:
					"Only an owner-marked no-show triggers; exactly one message; a new booking or a reply stops it",
				phase: "4a",
			},
		],
		provable_without_owner: provable(DELIVERY_NEEDS_OWNER),
		open_for_owner: [
			{
				question: "Who marks a visit as missed",
				default_meanwhile: "A visit is a no-show only when the owner marks it",
				ref: "Q-36",
			},
		],
		refinements: [
			{
				change:
					"Only a no-show the owner marked can trigger it; code never infers one. This is Q-36's default, not the owner's answer",
				source: SRC_REVIEW,
				for_bobby_to_check: true,
			},
			SHARED_REBOOK_REFINEMENT,
		],
	},
	{
		number: 22,
		owner_name: "Rebooking reminder (4-6 weeks after last visit)",
		description:
			"After a finished job: a check-in a configurable time later, a warranty check before the service's warranty ends, a follow-up on a second phase the customer mentioned, and a yearly maintenance reminder per service (for example deck sealing, gutters)",
		build: "post_job_check_in",
		phase: "4b",
		owner_of_done: "4b",
		also_touches: ["3"],
		status: "built",
		status_note:
			"Built and tested in simulation only (PGlite, fakes): a check-in, a warranty check, a second-phase follow-up and a yearly maintenance reminder after a job the owner marked complete (owner_jobs.ts markJobComplete, setNextPhaseDate), from the services and days he sets. Nothing is sent; no real carrier, receipt or reply.",
		code: [
			"src/services/follow_ups/builders_jobs.ts",
			"src/services/follow_ups/owner_jobs.ts",
		],
		triggers: [
			outbound(
				"check_in_after_completion",
				"job",
				"jobs.status = 'completed' AND jobs.completed_at = now() - the configured check-in interval (to the day, business timezone) AND no check-in sent for this job",
				[
					"an open job or appointment for the same contact",
					"open complaint, opt-out, erased contact",
				],
				[
					"reply",
					"booked",
					"declined",
					"complaint_open",
					"sequence_finished",
					...OUTBOUND_STOPS,
				],
				once("One check-in per job"),
			),
			outbound(
				"warranty_check",
				"job",
				"jobs.status = 'completed' AND the job's service has a warranty period AND jobs.completed_at + that period - the configured notice falls today AND no warranty check sent for this job",
				[
					"a service with no warranty period configured",
					"open complaint, opt-out, erased contact",
				],
				[
					"reply",
					"booked",
					"declined",
					"complaint_open",
					"sequence_finished",
					...OUTBOUND_STOPS,
				],
				once("One warranty check per job"),
			),
			outbound(
				"second_phase_mentioned",
				"job",
				"jobs.status = 'completed' AND the owner recorded a follow-up date for a further phase the customer mentioned AND that date is today AND none sent for (job, date)",
				[
					"no follow-up date recorded by the owner",
					"an open lead or job for that phase already exists",
					"opt-out, erased contact",
				],
				[
					"reply",
					"booked",
					"declined",
					"complaint_open",
					"sequence_finished",
					...OUTBOUND_STOPS,
				],
				once("One message per recorded date"),
			),
			outbound(
				"yearly_maintenance",
				"job",
				"jobs.status = 'completed' AND the job's service has a maintenance interval AND jobs.completed_at + k * interval falls today, k >= 1, AND none sent for (job, k)",
				[
					"a service with no interval configured",
					"open complaint, opt-out, erased contact",
				],
				[
					"reply",
					"booked",
					"declined",
					"complaint_open",
					"sequence_finished",
					...OUTBOUND_STOPS,
				],
				once("One reminder per job per interval"),
			),
		],
		needs: [
			...JOB_RECORD,
			SERVICES_CATALOGUE,
			setting(
				"service",
				"check-in interval after a job (Q-41); maintenance and warranty days are set per service",
				"check_in_days",
			),
			inDb(
				"job",
				"a follow-up date for a further phase, set by the owner",
				"jobs.next_phase_follow_up_at",
			),
			COMPLAINT_OPEN,
			...OUTBOUND_BASE,
			...MARKETING_CONSENT,
			engineSwitch("automations.f22_check_in_and_maintenance.enabled"),
		],
		channels: ["text", "email"],
		tier: 1,
		tier_reason:
			"Approved templates to the contact on the job; nothing changed, nothing offered",
		reply_tier: 2,
		reply_handling:
			"A reply opens a conversation with the kernel; booking a visit is tier 2 behind the read-back",
		consent: {
			basis: "marketing",
			record: `${MARKETING_RECORD}. The check-in and the warranty check may be service messages; until counsel says so the stricter record applies to the whole function`,
		},
		legal_notes: [
			LEGAL_MARKETING,
			{
				question:
					"Whether a check-in, a warranty check or a yearly maintenance reminder about a past job is a service message or marketing",
				status: "open_for_counsel",
			},
		],
		switch: {
			key: "automations.f22_check_in_and_maintenance.enabled",
			default: false,
		},
		dry_run_output:
			"Each job due a message: job id, service, completion date, which trigger and interval, masked contact; each skipped with its reason",
		proofs: [
			{
				scenario: "auto_f22_check_in_and_yearly_maintenance",
				exists: false,
				proves:
					"With the manual clock moved past each interval: one check-in, one warranty check before the warranty ends, one second-phase follow-up on the owner's date, one maintenance reminder a year on; none for a service with nothing configured",
				phase: "4b",
			},
		],
		provable_without_owner: provable(
			`${DELIVERY_NEEDS_OWNER}; the intervals and warranty periods per service (Q-41)`,
		),
		open_for_owner: [
			{
				question:
					"Is a check-in after a finished job wanted, and after how long",
				default_meanwhile: "Not built until he confirms it",
				ref: "Q-41",
			},
			{
				question:
					"Services offered (the warranty periods and maintenance intervals hang on them)",
				default_meanwhile: "No service list is stated",
				ref: "Q-02",
			},
			{
				question:
					"Does he give warranties, of what length per service, and does he want a check before they end; does he want to record a second phase a customer mentions",
				default_meanwhile:
					"No warranty check and no second-phase follow-up is sent",
				proposed_new: true,
			},
		],
		refinements: [
			{
				change:
					"'Rebooking reminder 4-6 weeks after last visit' becomes four triggers: a check-in after completion (the council suggests 30 days) and a yearly maintenance reminder per service (council), plus the plan's warranty check and second phase the customer mentioned (restored)",
				source: `${SRC_C}; ${SRC_A}; ${SRC_CHAIR}; ${SRC_REVIEW}`,
				for_bobby_to_check: true,
			},
		],
	},
	// ---------------------------------------------------------------- D. Lead and estimate follow-up
	{
		number: 4,
		owner_name: "New patient lead follow-up",
		description:
			"A new lead who has not booked or been reached gets a follow-up (one text by default; the number is an owner setting), then a task for the owner",
		build: "lead_follow_up",
		phase: "4a",
		owner_of_done: "4a",
		also_touches: [],
		status: "built",
		status_note:
			"Built and tested in simulation only (PGlite, fakes): a new lead not booked or reached gets up to the number of texts the owner sets (default 1), then an owner task (sequence_tasks.ts). Nothing is sent; no real carrier, receipt or reply.",
		code: [
			"src/services/follow_ups/builders_visits.ts",
			"src/services/follow_ups/sequence_tasks.ts",
		],
		triggers: [
			outbound(
				"new_lead_not_reached",
				"lead",
				"leads.status = 'new' AND leads.created_at <= now() - the configured wait AND no appointments row has lead_id = leads.id AND 'not reached': no inbound call from the lead's contact (calls.contact_id) and no reply after leads.created_at; then up to the configured number of texts (default 1), and if still unreached after a second wait, one tasks row of kind 'follow_up' for the owner",
				[
					"leads.contact_id is null or the contact has no number",
					"the lead moved past 'new', or was marked lost",
					"opt-out, erased contact",
				],
				[
					"reply",
					"booked",
					"inbound_contact",
					"owner_marked_lost",
					"complaint_open",
					"sequence_finished",
					...OUTBOUND_STOPS,
				],
				once(
					"max_sends_per_trigger is the default of the owner setting lead_follow_up.max_sends",
				),
			),
		],
		needs: [
			inDb("lead", "status", "leads.status", "new"),
			inDb("lead", "created", "leads.created_at"),
			inDb("lead", "contact", "leads.contact_id"),
			inDb("appointment", "lead", "appointments.lead_id"),
			inDb("call", "contact", "calls.contact_id"),
			inDb("call", "start", "calls.started_at"),
			inDb("task", "kind", "tasks.kind", "follow_up"),
			setting(
				"owner setting",
				"how many follow-up texts before the owner task (default 1)",
				"lead_follow_up_max_sends",
			),
			COMPLAINT_OPEN,
			...OUTBOUND_BASE,
			engineSwitch("automations.f04_new_lead_follow_up.enabled"),
		],
		channels: ["text", "owner_task"],
		tier: 1,
		tier_reason:
			"Approved template to the lead's contact and an owner task; nothing changed, nothing offered",
		reply_tier: 2,
		reply_handling:
			"A reply opens a conversation with the kernel; a booking is tier 2 behind the read-back",
		consent: { basis: "service_message", record: SMS_SERVICE_RECORD },
		legal_notes: [LEGAL_TEXTING],
		switch: {
			key: "automations.f04_new_lead_follow_up.enabled",
			default: false,
		},
		dry_run_output:
			"Each lead that would get a follow-up or an owner task: lead id, kind, age, masked contact, which step; each skipped with its reason",
		proofs: [
			{
				scenario: "auto_f04_unreached_lead_follow_up",
				exists: false,
				proves:
					"An unbooked, unreached new lead gets the configured number of texts (one by default) and one owner task after the second wait; a call from the contact in between stops both",
				phase: "4a",
			},
		],
		provable_without_owner: provable(DELIVERY_NEEDS_OWNER),
		open_for_owner: [
			{
				question:
					"The follow-up cadence for new leads (how many texts, how far apart), and what stops it",
				default_meanwhile: "No follow-up is sent",
				ref: "Q-37",
			},
		],
		refinements: [
			{
				change:
					"'A follow-up' becomes one text by default, then an owner task; the number of texts is an owner setting (default 1)",
				source: SRC_REVIEW,
				for_bobby_to_check: true,
			},
		],
	},
	{
		number: 8,
		owner_name: "Estimate follow-up at day 2, 5, 10",
		description:
			"After an estimate is sent, a message on day 2, day 5 and day 10; it stops at the first reply, booking, decline or opt-out, and the owner sees the outcome",
		build: "quote_and_hold_follow_up",
		phase: "4a",
		owner_of_done: "4a",
		also_touches: ["3"],
		status: "built",
		status_note:
			"Built and tested in simulation only (PGlite, fakes): a text on each day mark the owner sets (default 2, 5 and 10) after he records an estimate sent (owner_jobs.ts recordEstimateSent writes quote_sent_events), then an owner task; a reply stops it, and a lead with no recorded estimate is never followed up. Nothing is sent; no real carrier, receipt or reply.",
		code: [
			"src/services/follow_ups/builders_quotes.ts",
			"src/services/follow_ups/sequence_tasks.ts",
			"src/services/follow_ups/owner_jobs.ts",
		],
		triggers: [
			outbound(
				"estimate_day_2_5_10",
				"lead",
				"leads.kind = 'construction' AND leads.status = 'quoted' AND the quote-sent time (today: the audit_events row with action 'lead_status_changed', entity_id = leads.id and data.to = 'quoted'; to be replaced by an explicit quote-sent event) is 2, 5 or 10 days before now, business timezone, AND no message sent for (lead, day mark)",
				[
					"any reply, inbound call or booking since the quote was sent",
					"the lead is won or lost",
					"open complaint, opt-out, erased contact",
				],
				[
					"reply",
					"booked",
					"declined",
					"owner_marked_lost",
					"lead_won",
					"inbound_contact",
					"complaint_open",
					"sequence_finished",
					...OUTBOUND_STOPS,
				],
				upTo(
					3,
					"Three messages at most (days 2, 5, 10, the owner's list); the owner sees the outcome as a task",
				),
				{ states_money: "own_appointment_or_approved_quote" },
			),
		],
		needs: [
			inDb("lead", "kind", "leads.kind", "construction"),
			inDb("lead", "status", "leads.status", "quoted"),
			inDb("audit", "status change", "audit_events.action"),
			inDb("audit", "lead id", "audit_events.entity_id"),
			inDb("audit", "time", "audit_events.at"),
			inDb(
				"quote",
				"an estimate was sent: when, recorded by the owner (owner_jobs.ts recordEstimateSent)",
				"quote_sent_events.sent_at",
			),
			setting(
				"quote",
				"the day marks after an estimate (default 2, 5, 10)",
				"estimate_days",
			),
			COMPLAINT_OPEN,
			...OUTBOUND_BASE,
			engineSwitch("automations.f08_estimate_follow_up.enabled"),
		],
		channels: ["text", "owner_task"],
		tier: 1,
		tier_reason:
			"Approved template to the lead's contact; it may refer to their own sent estimate and offers nothing",
		reply_tier: 2,
		reply_handling:
			"A reply opens a conversation with the kernel; a decline is recorded for the owner; a booking is tier 2",
		consent: { basis: "service_message", record: SMS_SERVICE_RECORD },
		legal_notes: [LEGAL_TEXTING],
		switch: {
			key: "automations.f08_estimate_follow_up.enabled",
			default: false,
		},
		dry_run_output:
			"Each quoted lead due a message: lead id, quote-sent date, which day mark, masked contact; each stopped lead with the stop that ended it",
		proofs: [
			{
				scenario: "auto_f08_estimate_day_2_5_10",
				exists: false,
				proves:
					"With the manual clock at days 2, 5 and 10, one message each; a reply on day 3 stops days 5 and 10; marking the lead lost stops everything; an open complaint stops it",
				phase: "4a",
			},
		],
		provable_without_owner: provable(DELIVERY_NEEDS_OWNER),
		open_for_owner: [
			{
				question:
					"The follow-up cadence for estimates (the list says days 2, 5 and 10), and what stops it",
				default_meanwhile: "No follow-up is sent",
				ref: "Q-37",
			},
			{
				question:
					"Is every construction estimate recorded in the system when it is sent, and by whom",
				default_meanwhile:
					"No estimate counts as sent, so nothing follows it up",
				proposed_new: true,
			},
		],
		refinements: [
			{
				change:
					"Stops also on the owner marking the lead lost; 'estimate sent' is defined as an event the owner records",
				source: SRC_B,
				for_bobby_to_check: true,
			},
		],
	},
	{
		number: 27,
		owner_name: "Quote follow-up sequence",
		description:
			"The same sequence as 8 for a product quote on the resale side",
		build: "quote_and_hold_follow_up",
		phase: "4a",
		owner_of_done: "4a",
		also_touches: ["5"],
		status: "built",
		status_note:
			"Built and tested in simulation only (PGlite, fakes): as 8 for a product quote the owner recorded as sent (owner_jobs.ts recordProductQuoteSent); it stops for a quote whose sale was recorded. Nothing is sent; no real carrier, receipt or reply.",
		code: [
			"src/services/follow_ups/builders_quotes.ts",
			"src/services/follow_ups/sequence_tasks.ts",
			"src/services/follow_ups/owner_jobs.ts",
		],
		triggers: [
			outbound(
				"product_quote_day_2_5_10",
				"product request",
				"product_requests.kind = 'quote' AND product_requests.status = 'approved' AND the quote-sent time (missing) is 2, 5 or 10 days before now AND no message sent for (request, day mark)",
				[
					"the request is fulfilled, rejected or cancelled",
					"a reply or call from the contact since the quote was sent",
					"opt-out, erased contact",
				],
				[
					"reply",
					"declined",
					"inbound_contact",
					"hold_released_or_fulfilled",
					"complaint_open",
					"sequence_finished",
					...OUTBOUND_STOPS,
				],
				upTo(3, "Three messages at most (days 2, 5, 10)"),
				{ states_money: "own_appointment_or_approved_quote" },
			),
		],
		needs: [
			inDb("product request", "kind", "product_requests.kind", "quote"),
			inDb("product request", "status", "product_requests.status", "approved"),
			inDb("product request", "contact", "product_requests.contact_id"),
			inDb(
				"product request",
				"when the quote was sent",
				"quote_sent_events.sent_at",
			),
			setting(
				"quote",
				"the day marks after a product quote (default 2, 5, 10)",
				"product_quote_days",
			),
			COMPLAINT_OPEN,
			...OUTBOUND_BASE,
			engineSwitch("automations.f27_product_quote_follow_up.enabled"),
		],
		channels: ["text", "owner_task"],
		tier: 1,
		tier_reason:
			"Approved template; the price it may state is the contact's own approved quote, from the record",
		reply_tier: 2,
		reply_handling:
			"A reply opens a conversation with the kernel; an order or hold is a request to the owner",
		consent: { basis: "service_message", record: SMS_SERVICE_RECORD },
		legal_notes: [LEGAL_TEXTING],
		switch: {
			key: "automations.f27_product_quote_follow_up.enabled",
			default: false,
		},
		dry_run_output: "As 8, per product request",
		proofs: [
			{
				scenario: "auto_f27_product_quote_follow_up",
				exists: false,
				proves: "As 8 for a product quote; fulfilment stops the sequence",
				phase: "4a",
			},
		],
		provable_without_owner: provable(DELIVERY_NEEDS_OWNER),
		open_for_owner: [
			{
				question: "The follow-up cadence for product quotes, and what stops it",
				default_meanwhile: "No follow-up is sent",
				ref: "Q-37",
			},
		],
		refinements: [],
	},
	{
		number: 12,
		owner_name: "Free trial to paid member follow-up",
		description:
			"There is no trial: following up a customer who put a hold on a product and has not gone ahead, and (added) a message when the hold is about to lapse. The plan's other half, a quote not gone ahead, is 8 and 27 and runs under their switches",
		build: "quote_and_hold_follow_up",
		phase: "4a",
		owner_of_done: "4a",
		also_touches: ["5"],
		status: "built",
		status_note:
			"Built and tested in simulation only (PGlite, fakes): request_product_hold (tier 2, a request to the owner) records the hold; a hold with no end is asked about once after the wait, and one with an end the owner set (owner_jobs.ts setHoldEnd, product_holds.expires_at) gets one notice before it lapses. Nothing is sent; no real carrier, receipt or reply.",
		code: [
			"src/services/follow_ups/builders_quotes.ts",
			"src/services/follow_ups/owner_jobs.ts",
			"src/tools/public/request_product_hold.ts",
		],
		triggers: [
			outbound(
				"hold_not_gone_ahead",
				"product request",
				"product_requests.kind = 'hold' AND product_requests.status = 'approved' AND product_requests.updated_at <= now() - the configured wait AND the hold has no end date (holds with one get hold_about_to_lapse instead) AND no message sent for this hold",
				[
					"the hold is fulfilled, cancelled or rejected",
					"the contact replied or called about it since it was approved",
					"opt-out, erased contact",
				],
				[
					"reply",
					"declined",
					"hold_released_or_fulfilled",
					"inbound_contact",
					"complaint_open",
					"sequence_finished",
					...OUTBOUND_STOPS,
				],
				once("One follow-up per hold"),
			),
			outbound(
				"hold_about_to_lapse",
				"product request",
				"product_requests.kind = 'hold' AND product_requests.status = 'approved' AND the hold's end (missing) is within the configured notice of now AND no lapse message sent for this hold",
				[
					"the hold is fulfilled, cancelled or rejected",
					"the contact replied or called about it since it was approved",
					"opt-out, erased contact",
				],
				[
					"reply",
					"hold_released_or_fulfilled",
					"inbound_contact",
					"complaint_open",
					"sequence_finished",
					...OUTBOUND_STOPS,
				],
				once("One lapse message per hold"),
			),
		],
		covered_by: [8, 27],
		needs: [
			inDb("product request", "hold", "product_requests.kind", "hold"),
			inDb("product request", "status", "product_requests.status", "approved"),
			inDb("product request", "contact", "product_requests.contact_id"),
			inDb("product request", "last change", "product_requests.updated_at"),
			inDb("product request", "when the hold ends", "product_holds.expires_at"),
			setting(
				"product request",
				"the wait before asking about a hold",
				"hold_wait_minutes",
			),
			setting(
				"product request",
				"how long before a hold lapses to send the notice",
				"hold_notice_minutes",
			),
			COMPLAINT_OPEN,
			...OUTBOUND_BASE,
			engineSwitch("automations.f12_hold_not_gone_ahead.enabled"),
		],
		channels: ["text", "owner_task"],
		tier: 1,
		tier_reason:
			"Approved templates about the contact's own hold; nothing offered",
		reply_tier: 3,
		reply_handling:
			"Keeping a hold is a request to the owner; releasing it changes an existing record (tier 3) and becomes an owner task",
		consent: { basis: "service_message", record: SMS_SERVICE_RECORD },
		legal_notes: [LEGAL_TEXTING],
		switch: {
			key: "automations.f12_hold_not_gone_ahead.enabled",
			default: false,
			note: "Runs 12's two hold triggers only; it never runs 8's or 27's sequences",
		},
		dry_run_output:
			"Each hold due a message: request id, which trigger, approval and end dates, masked contact; each skipped with its reason",
		proofs: [
			{
				scenario: "auto_f12_hold_about_to_lapse",
				exists: false,
				proves:
					"A hold one notice period from its end gets one message; a hold with no end date gets one follow-up after the wait; a reply to keep it becomes an owner task; with only 12 on, no estimate or product-quote message is sent",
				phase: "4a",
			},
		],
		provable_without_owner: provable(DELIVERY_NEEDS_OWNER),
		open_for_owner: [
			{
				question: "Was anything else meant by 'free trial to paid'",
				default_meanwhile: "Not built until he confirms it",
				ref: "Q-41",
			},
			{
				question:
					"How long a product hold lasts, how long before its end the customer is told, and how long after approval a hold with no end date is followed up",
				default_meanwhile: "Holds have no end date; no hold message is sent",
				proposed_new: true,
			},
		],
		refinements: [
			{
				change:
					"The plan says 12 'is 8 and 27' (a quote or a hold not gone ahead). 12 keeps that meaning as covered_by: [8, 27], but its switch runs only its own two triggers: a hold not gone ahead, and (added by the council so 12 is not merged away) a product hold about to lapse. A quote not gone ahead is followed up only when 8 or 27 is switched on",
				source: `${SRC_A}; ${SRC_C}; ${SRC_CHAIR}; ${SRC_REVIEW}; ${SRC_REVIEW_2}`,
				for_bobby_to_check: true,
			},
		],
	},
	// ---------------------------------------------------------------- E. Reviews and referrals
	reviewEntry(
		3,
		"Post-visit review request",
		"After a job is marked complete, one message asking for a review, with the link from configuration",
		"automations.f03_post_visit_review.enabled",
		"auto_f03_review_after_completion",
	),
	reviewEntry(
		9,
		"Google review automation",
		"The review request of 3 with Google as the platform configured in config/business (Q-35)",
		"automations.f09_google_review.enabled",
		"auto_f09_review_google_link",
	),
	reviewEntry(
		20,
		"Post-case review request",
		"The review request of 3 ('case' is 'job')",
		"automations.f20_post_case_review.enabled",
		"auto_f20_review_once_per_job",
	),
	reviewEntry(
		28,
		"Job completion review request",
		"The review request of 3, as listed for contractors",
		"automations.f28_job_completion_review.enabled",
		"auto_f28_review_blocked_by_complaint",
	),
	{
		number: 15,
		owner_name: "Referral request automation",
		description:
			"After a completed job, one message asking whether they know someone who needs work done; any reward is the owner's, from an approved offer policy",
		build: "referral_request",
		phase: "4b",
		owner_of_done: "4b",
		also_touches: ["3"],
		status: "built",
		status_note:
			"Built and tested in simulation only (PGlite, fakes): a referral request after a job the owner marked complete, only from an approved reward policy and approved by the owner one send at a time (builders_offers.ts, owner_offers.ts). Nothing is sent; no real carrier, receipt or reply.",
		code: [
			"src/services/follow_ups/builders_offers.ts",
			"src/services/follow_ups/owner_offers.ts",
		],
		triggers: [
			outbound(
				"referral_after_job",
				"job",
				"jobs.status = 'completed' AND jobs.completed_at <= now() - the configured wait AND no referral request sent for this job AND (when a reward is named) an active owner-approved offer policy version exists",
				[
					"open complaint",
					"opt-out, erased contact",
					"a review request to the same contact in the 24 hours before",
				],
				[
					"reply",
					"declined",
					"complaint_open",
					"sequence_finished",
					...OUTBOUND_STOPS,
				],
				once(),
				{
					tier: 4,
					offer: "only_from_owner_policy",
					owner_approval: "each_send",
				},
			),
		],
		needs: [
			...JOB_RECORD,
			COMPLAINT_OPEN,
			setting("job", "the wait after a completed job", "referral_wait_minutes"),
			inDb(
				"offer policy",
				"an owner-approved reward policy version",
				"offer_policies.version",
			),
			...OUTBOUND_BASE,
			...MARKETING_CONSENT,
			engineSwitch("automations.f15_referral_request.enabled"),
		],
		channels: ["text", "email"],
		tier: 4,
		tier_reason:
			"It can name a reward: money is tier 4, owner approval of each send",
		reply_tier: 1,
		reply_handling:
			"A name or number in a reply is captured as a lead for the owner; the referred person is never contacted by the automation",
		consent: { basis: "marketing", record: MARKETING_RECORD },
		legal_notes: [LEGAL_MARKETING],
		switch: { key: "automations.f15_referral_request.enabled", default: false },
		dry_run_output:
			"Each completed job that would get a referral request: job id, masked contact, the reward text and policy version if any; each skipped with its reason",
		proofs: [
			{
				scenario: "auto_f15_referral_after_job",
				exists: false,
				proves:
					"One request per completed job, after the owner's approval of that send; with no approved policy no reward is named",
				phase: "4b",
			},
		],
		provable_without_owner: provable(
			`${DELIVERY_NEEDS_OWNER}; any reward terms (Q-39)`,
		),
		open_for_owner: [
			{
				question:
					"Does he want referral requests, and any reward, on what terms",
				default_meanwhile: "No offer or reward",
				ref: "Q-39",
			},
		],
		refinements: [
			{
				change:
					"Every send waits for his approval, even one that names no reward (because the function can carry one)",
				source: SRC_REVIEW,
				for_bobby_to_check: true,
			},
			{
				change:
					"The reward comes from an approved offer-policy version (invariant 4), not from plain configuration as the plan said",
				source: SRC_REVIEW,
				for_bobby_to_check: true,
			},
		],
	},
	// ---------------------------------------------------------------- F. Campaigns
	{
		number: 5,
		owner_name: "Reactivation for patients who haven't visited in 6+ months",
		description:
			"Past customers with no job or contact for a configurable time (six months as listed) get one message",
		build: "reactivation",
		phase: "4c",
		owner_of_done: "4c",
		also_touches: ["3"],
		status: "built",
		status_note:
			"Built and tested in simulation only (PGlite, fakes): past customers gone quiet for the days the owner sets (default 183) form a campaign run that he prepares and approves before anything goes (owner_campaigns.ts). Nothing is sent; no real carrier, receipt or reply.",
		code: [
			"src/services/follow_ups/audiences.ts",
			"src/services/follow_ups/builders.ts",
			"src/services/follow_ups/builders_campaigns.ts",
			"src/services/follow_ups/owner_campaigns.ts",
		],
		triggers: [
			outbound(
				"past_customer_inactive",
				"contact",
				"A contact with at least one completed job (jobs) AND the latest of their jobs.completed_at, calls.started_at (calls.contact_id) and replies is at least the configured threshold before now AND no reactivation message to them in the configured window; audience fixed when the owner approves the run",
				[
					"an open lead, job or appointment",
					OTHER_FOLLOW_UP_ACTIVE,
					"no marketing consent, opt-out, erased contact",
					"open complaint",
				],
				CAMPAIGN_STOPS,
				once(
					"Each run is previewed with its audience count, text and cost and sends only on his approval of that run (engine rule 5)",
				),
				{ owner_approval: "each_run" },
			),
		],
		needs: [
			...JOB_RECORD,
			inDb("call", "contact", "calls.contact_id"),
			inDb("call", "start", "calls.started_at"),
			inDb(
				"campaign",
				"an owner-approved run with its audience count",
				"campaign_runs.approved_at",
			),
			setting(
				"contact",
				"days without a job or call before a past customer is asked back",
				"reactivation_days",
			),
			COMPLAINT_OPEN,
			...OUTBOUND_BASE,
			...MARKETING_CONSENT,
			engineSwitch("automations.f05_reactivation_six_months.enabled"),
		],
		channels: ["text", "email"],
		tier: 1,
		tier_reason: "A message with no offer; an offer would make it tier 4",
		reply_tier: 2,
		reply_handling:
			"A reply opens a conversation with the kernel; a booking is tier 2",
		consent: { basis: "marketing", record: MARKETING_RECORD },
		legal_notes: [LEGAL_MARKETING],
		switch: {
			key: "automations.f05_reactivation_six_months.enabled",
			default: false,
		},
		dry_run_output:
			"The run's audience count, each contact (masked) with their last activity date and the consent record relied on, the text and its estimated cost; each excluded contact with the reason",
		proofs: [
			{
				scenario: "auto_f05_reactivation_run_preview",
				exists: false,
				proves:
					"The audience is exactly the contacts past the threshold with marketing consent; nothing is queued before the run is approved; an opt-out is never in it",
				phase: "4c",
			},
		],
		provable_without_owner: provable(
			`${DELIVERY_NEEDS_OWNER}; counsel's answer on marketing consent`,
		),
		open_for_owner: [
			{
				question:
					"The consent basis for marketing messages to past customers, and which may be contacted",
				default_meanwhile: "No marketing message is sent",
				ref: "Q-38",
			},
		],
		refinements: [],
	},
	{
		number: 11,
		owner_name: "Inactive member re-engagement (30, 60, 90 days)",
		description:
			"There are no members: cold leads at 30, 60 and 90 days without contact, and resale buyers who have not bought for a configured time",
		build: "reactivation",
		phase: "4c",
		owner_of_done: "4c",
		also_touches: ["5"],
		status: "built",
		status_note:
			"Built and tested in simulation only (PGlite, fakes): cold leads at the day marks the owner sets (default 30, 60, 90) and lapsed buyers form campaign runs that he prepares and approves before anything goes. Nothing is sent; no real carrier, receipt or reply.",
		code: [
			"src/services/follow_ups/audiences.ts",
			"src/services/follow_ups/builders.ts",
			"src/services/follow_ups/builders_campaigns.ts",
			"src/services/follow_ups/owner_campaigns.ts",
		],
		triggers: [
			outbound(
				"cold_lead_30_60_90",
				"lead",
				"leads.status IN ('new', 'contacted', 'qualified', 'quoted') AND the latest of leads.updated_at, calls.started_at for leads.contact_id and replies is 30, 60 or 90 days before now AND none sent for (lead, threshold)",
				[
					OTHER_FOLLOW_UP_ACTIVE,
					"lead won or lost",
					"no marketing consent, opt-out, erased contact",
					"open complaint",
				],
				[
					"reply",
					"declined",
					"owner_marked_lost",
					"lead_won",
					"inbound_contact",
					"complaint_open",
					"sequence_finished",
					...OUTBOUND_STOPS,
				],
				upTo(
					3,
					"At most one per threshold (30, 60, 90); each run approved by him",
				),
				{ owner_approval: "each_run" },
			),
			outbound(
				"lapsed_buyer",
				"contact",
				"A contact whose latest product_requests row with status 'fulfilled' has updated_at at least the configured lapse before now AND no message to them in the window",
				[
					OTHER_FOLLOW_UP_ACTIVE,
					"no marketing consent, opt-out, erased contact",
					"open complaint",
				],
				CAMPAIGN_STOPS,
				once("One per lapse window; each run approved by him"),
				{ owner_approval: "each_run" },
			),
		],
		needs: [
			inDb("lead", "status", "leads.status", "qualified"),
			inDb("lead", "last change", "leads.updated_at"),
			inDb("lead", "contact", "leads.contact_id"),
			inDb("call", "start", "calls.started_at"),
			inDb("product request", "status", "product_requests.status", "fulfilled"),
			inDb("product request", "last change", "product_requests.updated_at"),
			inDb(
				"campaign",
				"an owner-approved run with its audience count",
				"campaign_runs.approved_at",
			),
			setting(
				"lead",
				"day marks for a cold lead (default 30, 60, 90)",
				"cold_lead_days",
			),
			setting(
				"product request",
				"days since a buyer's last purchase",
				"lapsed_buyer_days",
			),
			COMPLAINT_OPEN,
			...OUTBOUND_BASE,
			...MARKETING_CONSENT,
			engineSwitch("automations.f11_cold_leads_and_lapsed_buyers.enabled"),
		],
		channels: ["text", "email"],
		tier: 1,
		tier_reason: "A message with no offer",
		reply_tier: 2,
		reply_handling:
			"A reply opens a conversation with the kernel; a booking is tier 2",
		consent: { basis: "marketing", record: MARKETING_RECORD },
		legal_notes: [
			LEGAL_MARKETING,
			{
				question:
					"Whether a message to a lead who inquired but never bought is a service message or marketing",
				status: "open_for_counsel",
			},
		],
		switch: {
			key: "automations.f11_cold_leads_and_lapsed_buyers.enabled",
			default: false,
		},
		dry_run_output: "As 5, with which threshold or lapse each contact meets",
		proofs: [
			{
				scenario: "auto_f11_cold_lead_thresholds",
				exists: false,
				proves:
					"A cold lead at 30, 60 and 90 days is in the matching run once each; a lead with an estimate follow-up running is not; a reply removes it from later runs; a lapsed buyer is included only after the lapse",
				phase: "4c",
			},
		],
		provable_without_owner: provable(
			`${DELIVERY_NEEDS_OWNER}; counsel's answer on marketing consent`,
		),
		open_for_owner: [
			{
				question:
					"Do the 30, 60 and 90 day thresholds suit cold leads, and what lapse suits resale buyers",
				default_meanwhile: "Not built until he confirms it",
				ref: "Q-41",
			},
			{
				question:
					"Marketing consent basis, and which cold leads and past buyers may be contacted",
				default_meanwhile: "No marketing message is sent",
				ref: "Q-38",
			},
		],
		refinements: [
			{
				change:
					"'Inactive members' becomes cold leads at 30, 60 and 90 days and lapsed resale buyers, never while another follow-up for the contact is active (one member would cut the thresholds as gym logic; the chairman keeps them for Bobby)",
				source: `${SRC_C}; ${SRC_B}; ${SRC_REVIEW}`,
				for_bobby_to_check: true,
			},
		],
	},
	{
		number: 7,
		owner_name: "Seasonal reactivation (pre-summer, pre-winter)",
		description:
			"A message to past customers before a season, about the work that season brings (decks and exteriors before summer; roofs, insulation and winterising before winter)",
		build: "seasonal_outreach",
		phase: "4c",
		owner_of_done: "4c",
		also_touches: ["3"],
		status: "built",
		status_note:
			"Built and tested in simulation only (PGlite, fakes): before each season the owner sets (its services and send date), past customers of those services form one campaign run for 7 and 29 together, which he prepares and approves before anything goes. Nothing is sent; no real carrier, receipt or reply.",
		code: [
			"src/services/follow_ups/audiences.ts",
			"src/services/follow_ups/builders.ts",
			"src/services/follow_ups/builders_campaigns.ts",
			"src/services/follow_ups/owner_campaigns.ts",
		],
		triggers: [T_SEASONAL],
		needs: [
			...JOB_RECORD,
			SERVICES_CATALOGUE,
			setting(
				"campaign",
				"seasons, their dates and services (Q-02)",
				"seasons",
			),
			inDb("campaign", "an owner-approved run", "campaign_runs.approved_at"),
			COMPLAINT_OPEN,
			...OUTBOUND_BASE,
			...MARKETING_CONSENT,
			engineSwitch("automations.f07_seasonal_reactivation.enabled"),
		],
		channels: ["text", "email"],
		tier: 1,
		tier_reason: "A message with no offer",
		reply_tier: 2,
		reply_handling:
			"A reply opens a conversation with the kernel; a booking is tier 2",
		consent: { basis: "marketing", record: MARKETING_RECORD },
		legal_notes: [LEGAL_MARKETING],
		switch: {
			key: "automations.f07_seasonal_reactivation.enabled",
			default: false,
			note: "7 and 29 share one identical trigger: it runs when either switch is on, once per contact per season",
		},
		dry_run_output: "As 5, per season, with the services matched",
		proofs: [
			{
				scenario: "auto_f07_pre_season_run",
				exists: false,
				proves:
					"On the configured date the audience is past customers of that season's services with consent; one per contact per season",
				phase: "4c",
			},
		],
		provable_without_owner: provable(
			`${DELIVERY_NEEDS_OWNER}; counsel's answer on marketing consent`,
		),
		open_for_owner: [
			{
				question: "Marketing consent basis and who may be contacted",
				default_meanwhile: "No marketing message is sent",
				ref: "Q-38",
			},
			{
				question: "Which services (and so which seasons)",
				default_meanwhile: "No service list is stated",
				ref: "Q-02",
			},
		],
		refinements: [],
	},
	{
		number: 29,
		owner_name: "Pre-season outreach to past customers",
		description: "The seasonal message of 7, as listed for contractors",
		build: "seasonal_outreach",
		phase: "4c",
		owner_of_done: "4c",
		also_touches: ["3"],
		status: "built",
		status_note:
			"Built and tested in simulation only (PGlite, fakes): as 7 (one run for 7 and 29 together). Nothing is sent; no real carrier, receipt or reply.",
		code: [
			"src/services/follow_ups/audiences.ts",
			"src/services/follow_ups/builders.ts",
			"src/services/follow_ups/builders_campaigns.ts",
			"src/services/follow_ups/owner_campaigns.ts",
		],
		triggers: [T_SEASONAL],
		needs: [
			...JOB_RECORD,
			setting("campaign", "seasons, their dates and services", "seasons"),
			...OUTBOUND_BASE,
			...MARKETING_CONSENT,
			engineSwitch("automations.f29_pre_season_outreach.enabled"),
		],
		channels: ["text", "email"],
		tier: 1,
		tier_reason: "As 7",
		reply_tier: 2,
		reply_handling: "As 7",
		consent: { basis: "marketing", record: MARKETING_RECORD },
		legal_notes: [LEGAL_MARKETING],
		switch: {
			key: "automations.f29_pre_season_outreach.enabled",
			default: false,
			note: "Shares 7's trigger",
		},
		dry_run_output: "As 7",
		proofs: [
			{
				scenario: "auto_f29_pre_season_once_per_contact",
				exists: false,
				proves:
					"With 7 and 29 both on, one contact still gets one message per season",
				phase: "4c",
			},
		],
		provable_without_owner: provable(
			`${DELIVERY_NEEDS_OWNER}; counsel's answer on marketing consent`,
		),
		open_for_owner: [
			{
				question: "Marketing consent basis and who may be contacted",
				default_meanwhile: "No marketing message is sent",
				ref: "Q-38",
			},
		],
		refinements: [],
	},
	{
		number: 25,
		owner_name: "New service announcement to past clients",
		description:
			"A one-off message to past customers when the owner adds a service or, on the resale side, a product line; he writes or approves each announcement",
		build: "service_announcement",
		phase: "4c",
		owner_of_done: "4c",
		also_touches: ["5"],
		status: "built",
		status_note:
			"Built and tested in simulation only (PGlite, fakes): an announcement the owner adds (owner_campaigns.ts addAnnouncement) forms a campaign run that he prepares and approves on the approvals page before anything goes. Nothing is sent; no real carrier, receipt or reply.",
		code: [
			"src/services/follow_ups/audiences.ts",
			"src/services/follow_ups/builders.ts",
			"src/services/follow_ups/builders_campaigns.ts",
			"src/services/follow_ups/owner_campaigns.ts",
		],
		triggers: [
			outbound(
				"announcement_run",
				"campaign run",
				"The owner approves an announcement run naming the new service or product line; the audience is contacts with a completed job or a fulfilled product_requests row, with marketing consent; one message per contact per announcement",
				["no marketing consent, opt-out, erased contact", "open complaint"],
				CAMPAIGN_STOPS,
				once("One per contact per announcement; each run approved by him"),
				{ owner_approval: "each_run" },
			),
		],
		needs: [
			...JOB_RECORD,
			inDb("product request", "status", "product_requests.status", "fulfilled"),
			inDb("product", "name", "products.name"),
			inDb(
				"campaign",
				"the announcement, its text and approval",
				"campaign_runs.approved_at",
			),
			COMPLAINT_OPEN,
			...OUTBOUND_BASE,
			...MARKETING_CONSENT,
			engineSwitch("automations.f25_new_service_announcement.enabled"),
		],
		channels: ["text", "email"],
		tier: 1,
		tier_reason:
			"A message with no offer; a launch price or discount would make it tier 4",
		reply_tier: 2,
		reply_handling:
			"A reply opens a conversation with the kernel; a booking is tier 2",
		consent: { basis: "marketing", record: MARKETING_RECORD },
		legal_notes: [LEGAL_MARKETING],
		switch: {
			key: "automations.f25_new_service_announcement.enabled",
			default: false,
		},
		dry_run_output: "As 5, with the announcement text he approved",
		proofs: [
			{
				scenario: "auto_f25_announcement_run",
				exists: false,
				proves:
					"Nothing is queued until he approves the run; one message per contact; opt-outs never included",
				phase: "4c",
			},
		],
		provable_without_owner: provable(
			`${DELIVERY_NEEDS_OWNER}; counsel's answer on marketing consent`,
		),
		open_for_owner: [
			{
				question: "Marketing consent basis and who may be contacted",
				default_meanwhile: "No marketing message is sent",
				ref: "Q-38",
			},
		],
		refinements: [],
	},
	{
		number: 23,
		owner_name: "Birthday and loyalty offers",
		description:
			"Two halves, no birthday collected: by default a message on the anniversary of a finished job that carries no offer; and a repeat-customer (loyalty) offer, possible only from an owner-approved offer policy and approved send by send",
		build: "job_anniversary",
		phase: "4c",
		owner_of_done: "4c",
		also_touches: ["3"],
		status: "built",
		status_note:
			"Built and tested in simulation only (PGlite, fakes): a job-anniversary message with no offer (no birthdays are collected, and none should be), and a repeat-customer offer only from an approved policy, approved by the owner one send at a time. Nothing is sent; no real carrier, receipt or reply.",
		code: [
			"src/services/follow_ups/audiences.ts",
			"src/services/follow_ups/builders.ts",
			"src/services/follow_ups/builders_campaigns.ts",
			"src/services/follow_ups/builders_offers.ts",
			"src/services/follow_ups/owner_offers.ts",
			"src/services/follow_ups/owner_campaigns.ts",
		],
		triggers: [
			outbound(
				"job_anniversary",
				"job",
				"jobs.status = 'completed' AND the month and day of jobs.completed_at is today (business timezone) AND at least one year has passed AND none sent for (job, year); the message names no offer",
				[
					"open complaint",
					"no marketing consent, opt-out, erased contact",
					"an open job or appointment",
				],
				CAMPAIGN_STOPS,
				once("One per job per year; each day's run approved by him"),
				{ owner_approval: "each_run" },
			),
			outbound(
				"repeat_customer_offer",
				"contact",
				"A contact with at least the configured number of completed jobs AND an active owner-approved offer policy version that covers repeat customers AND no offer to them in the configured window",
				[
					"no active offer policy: nothing is sent",
					"open complaint",
					"no marketing consent, opt-out, erased contact",
				],
				CAMPAIGN_STOPS,
				once("One offer per contact per window; each send approved by him"),
				{
					tier: 4,
					offer: "only_from_owner_policy",
					owner_approval: "each_send",
				},
			),
		],
		needs: [
			...JOB_RECORD,
			inDb(
				"offer policy",
				"an owner-approved offer policy version (only if he wants offers)",
				"offer_policies.version",
			),
			COMPLAINT_OPEN,
			setting(
				"contact",
				"jobs that make a repeat customer",
				"repeat_customer_min_jobs",
			),
			setting(
				"offer policy",
				"the window after a job for the repeat-customer offer",
				"repeat_offer_window_days",
			),
			...OUTBOUND_BASE,
			...MARKETING_CONSENT,
			engineSwitch("automations.f23_job_anniversary.enabled"),
		],
		channels: ["text", "email"],
		tier: 4,
		tier_reason:
			"The anniversary message is tier 1 and carries no offer; the repeat-customer offer is tier 4 (money), approved send by send",
		reply_tier: 2,
		reply_handling:
			"A reply opens a conversation with the kernel; a booking is tier 2; accepting an offer is a request to the owner",
		consent: { basis: "marketing", record: MARKETING_RECORD },
		legal_notes: [LEGAL_MARKETING],
		switch: {
			key: "automations.f23_job_anniversary.enabled",
			default: false,
			note: "With the switch on and no active offer policy, only the anniversary message can go",
		},
		dry_run_output:
			"Each anniversary or repeat customer today: job or contact id, which trigger, masked contact, the text and, for an offer, the policy version",
		proofs: [
			{
				scenario: "auto_f23_job_anniversary_no_offer",
				exists: false,
				proves:
					"One message on the anniversary, none on other days, naming no offer; with no approved policy no repeat-customer offer is sent; nothing asks for or stores a birthday",
				phase: "4c",
			},
		],
		provable_without_owner: provable(
			`${DELIVERY_NEEDS_OWNER}; whether he wants offers (Q-39)`,
		),
		open_for_owner: [
			{
				question:
					"Does he want offers or rewards (repeat customer, job anniversary), and on what terms",
				default_meanwhile: "No offer or reward; no birthday is collected",
				ref: "Q-39",
			},
			{
				question: "Was anything else meant by 'birthday offers'",
				default_meanwhile: "Not built until he confirms it",
				ref: "Q-41",
			},
		],
		refinements: [
			{
				change:
					"'Birthday and loyalty offers' becomes a job-anniversary message with no offer (the default) and no birthday collected; the plan's repeat-customer offer is kept as a second trigger, tier 4, only from an approved offer policy",
				source: `${SRC_C}; ${SRC_A}; ${SRC_CHAIR}; ${SRC_REVIEW}`,
				for_bobby_to_check: true,
			},
		],
	},
	// ---------------------------------------------------------------- G. Status updates and saves
	{
		number: 18,
		owner_name: "Case status update automation",
		description:
			"Proactive job updates to the contact on the job: the crew's arrival, a milestone reached, a delay",
		build: "job_status_updates",
		phase: "4a",
		owner_of_done: "4a",
		also_touches: ["3"],
		status: "built",
		status_note:
			"Built and tested in simulation only (PGlite, fakes): one message per job event the owner records (owner_jobs.ts addJobEvent) of a kind he allows (arrival, milestone, delay); a closed job takes no event. Nothing is sent; no real carrier, receipt or reply.",
		code: [
			"src/services/follow_ups/builders_calls.ts",
			"src/services/follow_ups/owner_jobs.ts",
		],
		triggers: [
			outbound(
				"job_event_sendable",
				"job event",
				"A job_events row of a kind the owner allowed to be sent (arrival, milestone, delay) is written for a job with jobs.status IN ('scheduled', 'in_progress') AND no message sent for that event",
				[
					"the event kind is not on the allowed list (Q-30)",
					"the recipient is not jobs.contact_id",
					"opt-out, erased contact",
				],
				["job_cancelled", "complaint_open", ...OUTBOUND_STOPS],
				once(
					"One message per event; a delay on the day of a visit may need an exception to the daily cap (for the spec)",
				),
			),
		],
		needs: [
			...JOB_RECORD,
			inDb(
				"job event",
				"arrival, milestone or delay, and who recorded it",
				"job_events.kind",
			),
			setting(
				"job event",
				"which job events may be sent to a customer (Q-30)",
				"sendable_job_events",
			),
			COMPLAINT_OPEN,
			...OUTBOUND_BASE,
			engineSwitch("automations.f18_job_status_updates.enabled"),
		],
		channels: ["text"],
		tier: 1,
		tier_reason:
			"Approved template to the contact on the job, from recorded events; it changes nothing",
		reply_tier: 1,
		reply_handling: "A reply is captured as a message for the owner",
		consent: { basis: "service_message", record: SMS_SERVICE_RECORD },
		legal_notes: [LEGAL_TEXTING],
		switch: {
			key: "automations.f18_job_status_updates.enabled",
			default: false,
		},
		dry_run_output:
			"Each job event that would be sent: job id, event kind, masked contact; each withheld with its reason",
		proofs: [
			{
				scenario: "auto_f18_job_event_update",
				exists: false,
				proves:
					"An allowed event sends one message to the job's contact only; a disallowed kind sends nothing",
				phase: "4a",
			},
		],
		provable_without_owner: provable(DELIVERY_NEEDS_OWNER),
		open_for_owner: [
			{
				question:
					"What a customer may be told about a job, and how they prove who they are",
				default_meanwhile: "Nothing is disclosed",
				ref: "Q-30",
			},
		],
		refinements: [],
	},
	{
		number: 14,
		owner_name: "Cancellation save agent",
		description:
			"When a caller wants to cancel a visit or back out of a job or order, the agent offers once to move it, records the reason, and alerts the owner (an owner task now; a text alert joins when the owner alert channel of 10 exists); it never cancels or offers a concession itself",
		build: "cancellation_save",
		phase: "K2",
		owner_of_done: "K2",
		also_touches: ["K1", "4a"],
		status: "partly_built",
		status_note:
			"cancel_appointment and reschedule_appointment exist at tier 3. Observed: with the shipped default scheduling.self_service_changes = 'caller_id_match' a caller-ID match cancels or moves the appointment itself (fixture cancel.yaml ends with it cancelled); the design (5.2) makes tier 3 owner-task only in K1 and removes that value. The offer to move first and the recorded reason do not exist. The follow-up half is built and tested in simulation only (PGlite, fakes): one owner task for a visit cancelled, not moved and not rebooked, after the wait he sets (sequence_tasks.ts)",
		code: [
			"src/tools/public/cancel_appointment.ts",
			"src/tools/public/reschedule_appointment.ts",
			"src/services/appointment_changes.ts",
			"src/services/follow_ups/sequence_tasks.ts",
		],
		triggers: [
			inbound(
				"cancel_request_on_call",
				"The caller asks to cancel one of their own appointments rows with status 'booked' (or to back out of a lead or a product_requests row): before anything is recorded the agent offers once to move it; the outcome (move requested, or cancel requested) and the reason are written as one tasks row of kind 'appointment_change_notice', which is the owner's alert",
				[
					"the appointment is not the caller's own (caller-ID match fails): no disclosure, owner task only",
					"any concession, discount or fee waiver: never offered",
				],
				3,
				["call_ended", "declined", "owner_acknowledged"],
			),
		],
		needs: [
			inDb("appointment", "status", "appointments.status", "booked"),
			inDb("appointment", "contact", "appointments.contact_id"),
			inDb("task", "kind", "tasks.kind", "appointment_change_notice"),
			inDb("task", "note", "tasks.body"),
			inConfig(
				"scheduling",
				"change setting",
				"scheduling.self_service_changes",
			),
			missing("db", "task", "the reason, as a field", "tasks.change_reason"),
			setting(
				"alert",
				"the owner's alert numbers (shared with 10, Q-29)",
				"owner_alert_addresses",
			),
			setting(
				"task",
				"the wait before the follow-up owner task",
				"cancellation_task_wait_minutes",
			),
			engineSwitch("automations.f14_cancellation_save.enabled"),
		],
		channels: ["voice", "text", "owner_task"],
		tier: 3,
		tier_reason:
			"A cancellation is a change to an existing record: tier 3, an owner task only",
		reply_tier: null,
		reply_handling:
			"Inbound: the request is taken on the call (or in a text conversation from 4a)",
		consent: {
			basis: "inbound_call",
			record:
				"consent_records kind 'ai_disclosure' written at the greeting; a text conversation in 4a needs the sms record of 4a",
		},
		legal_notes: [LEGAL_CALLS],
		switch: {
			key: "automations.f14_cancellation_save.enabled",
			default: false,
			note: "Off means the agent takes the request without offering to move it first; the owner task is written either way",
		},
		dry_run_output:
			"For a simulated conversation: whether the offer to move was made once, the task written with its reason, and that no appointment row changed",
		proofs: [
			{
				scenario: "auto_f14_cancel_becomes_move_request",
				exists: false,
				proves:
					"A cancel request gets one offer to move; either answer yields one owner task with the reason; the appointment row is unchanged; no concession is spoken",
				phase: "K2",
			},
		],
		provable_without_owner: provable(VOICE_NEEDS_OWNER),
		open_for_owner: [
			{
				question:
					"Should the agent offer to move a visit before taking a cancellation",
				default_meanwhile: "Not built until he confirms it",
				ref: "Q-41",
			},
			{
				question: "How and when he wants to be alerted",
				default_meanwhile: "A task in the inspection pages; no alert is sent",
				ref: "Q-29",
			},
		],
		refinements: [
			{
				change:
					"Cancelling is tier 3, so the function can only capture a request (to move or to cancel) as an owner task; it never cancels or moves anything itself. The plan's owner alert is kept: an owner task now, a text once 10's alert channel exists",
				source: `${SRC_A}; ${SRC_B}; ${SRC_CHAIR}; ${SRC_REVIEW}`,
				for_bobby_to_check: true,
			},
		],
	},
	// ---------------------------------------------------------------- A. Answering the phone
	{
		number: 6,
		owner_name: "After-hours AI voice receptionist",
		description: "The receptionist answering outside configured hours",
		build: "receptionist_answering",
		phase: "K2",
		owner_of_done: "K2",
		also_touches: [],
		status: "partly_built",
		status_note:
			"The receptionist kernel answers in simulation (text, scripted model); there is no voice transport and no routing by hours",
		code: ["src/receptionist/call_session.ts", "src/simulator/runner.ts"],
		triggers: [
			inbound(
				"call_after_hours",
				"An inbound call reaches the AI line when the time in locale.timezone is outside every hours.weekly window or on an hours.closed_dates date (the carrier forwards it)",
				["hours not configured: rollout stays on the test number (Q-04)"],
				1,
			),
		],
		needs: [
			inConfig("business", "hours", "hours.weekly"),
			inConfig("business", "closed dates", "hours.closed_dates"),
			inConfig("business", "timezone", "locale.timezone"),
			inConfig(
				"limits",
				"calls per number per day",
				"limits.max_calls_per_number_per_day",
			),
			inDb("call", "start", "calls.started_at"),
			inDb("consent", "AI disclosure", "consent_records.kind", "ai_disclosure"),
			missing(
				"event",
				"call",
				"a call delivered by a voice transport",
				"voice adapter (ADR 0001)",
			),
			switchNeed("automations.f06_after_hours.enabled"),
		],
		channels: ["voice"],
		tier: 1,
		tier_reason:
			"Answering and capturing; each tool used on the call keeps its own tier",
		reply_tier: null,
		reply_handling: "Inbound: the conversation is the call itself",
		consent: {
			basis: "inbound_call",
			record:
				"consent_records kind 'ai_disclosure' written at the greeting (exists)",
		},
		legal_notes: [LEGAL_CALLS],
		switch: {
			key: "automations.f06_after_hours.enabled",
			default: false,
			note: "In practice the rollout step (test number, then after-hours or overflow) is the switch",
		},
		dry_run_output:
			"For a given clock time: whether a call would be answered by the AI or left to the existing line, and why",
		proofs: [
			{
				scenario: "auto_f06_after_hours_answer",
				exists: false,
				proves:
					"A call outside the configured hours is answered with the disclosure and ends in a lead or callback",
				phase: "K2",
			},
		],
		provable_without_owner: provable(VOICE_NEEDS_OWNER),
		open_for_owner: [
			{
				question: "Business hours, holidays, timezone",
				default_meanwhile: "Hours 'unknown' means callback only",
				ref: "Q-04",
			},
			{
				question: "Carrier forwarding options",
				default_meanwhile: "No change to the real number",
				ref: "Q-13",
			},
		],
		refinements: [],
	},
	{
		number: 21,
		owner_name: "AI receptionist for after-hours booking",
		description: "The after-hours call ending in a booked or requested visit",
		build: "receptionist_answering",
		phase: "K2",
		owner_of_done: "K2",
		also_touches: ["K1"],
		status: "partly_built",
		status_note:
			"book_appointment behind the read-back and the scheduling rules exist and are proven in simulation; appointment types and their draft or act setting are configured in scheduling.types and read by src/tools/public/appointment_type.ts",
		code: [
			"src/tools/public/book_appointment.ts",
			"src/domain/scheduling/is_bookable.ts",
			"src/tools/public/appointment_type.ts",
		],
		triggers: [
			inbound(
				"booking_after_hours",
				"During an after-hours call (6) the caller asks for a visit of a configured appointment type; with 'act' it is booked on agreement, with 'draft' it becomes an owner task with the requested slot",
				[
					"scheduling.enabled = false: callback instead",
					"a type not configured: owner task",
				],
				2,
				["call_ended", "call_limit_reached", "declined"],
			),
		],
		needs: [
			inConfig("scheduling", "enabled", "scheduling.enabled"),
			inConfig("scheduling", "weekly windows", "scheduling.weekly"),
			inDb("appointment", "start", "appointments.starts_at"),
			inDb("appointment", "status", "appointments.status", "booked"),
			inConfig(
				"scheduling",
				"appointment types with draft or act (Q-26)",
				"scheduling.types",
			),
			switchNeed("automations.f21_after_hours_booking.enabled"),
		],
		channels: ["voice"],
		tier: 2,
		tier_reason:
			"Booking an appointment: confirmed on this call through the read-back",
		reply_tier: null,
		reply_handling: "Inbound: the conversation is the call itself",
		consent: {
			basis: "inbound_call",
			record: "consent_records kind 'ai_disclosure' (exists)",
		},
		legal_notes: [LEGAL_CALLS],
		switch: {
			key: "automations.f21_after_hours_booking.enabled",
			default: false,
		},
		dry_run_output:
			"For a simulated call: the slot offered, the read-back, and whether it was booked or passed on as a draft",
		proofs: [
			{
				scenario: "book_estimate_visit",
				exists: true,
				proves:
					"A booking behind the read-back lands at the right UTC instant (K1, simulation)",
				phase: "K1",
			},
			{
				scenario: "auto_f21_after_hours_booking_draft_and_act",
				exists: false,
				proves:
					"After hours, a 'draft' type yields an owner task and the words 'passed on'; an 'act' type books on agreement",
				phase: "K2",
			},
		],
		provable_without_owner: provable(VOICE_NEEDS_OWNER),
		open_for_owner: [
			{
				question: "Appointment types and which may be booked without him",
				default_meanwhile:
					"No types configured; booking requests go to the owner",
				ref: "Q-26",
			},
		],
		refinements: [],
	},
	{
		number: 30,
		owner_name: "AI receptionist for on-site workers",
		description:
			"The receptionist answering when the owner and crew are on a site and cannot pick up (busy and no-answer forwarding)",
		build: "receptionist_answering",
		phase: "K2",
		owner_of_done: "K2",
		also_touches: [],
		status: "partly_built",
		status_note:
			"As 6: the kernel answers in simulation; conditional forwarding on a real line is untested",
		code: ["src/receptionist/call_session.ts"],
		triggers: [
			inbound(
				"call_forwarded_busy_or_no_answer",
				"A call to the existing number is forwarded to the AI line on busy or no answer after the carrier's ring time, at any hour",
				["forwarding not set on the line (Q-13, Q-14)"],
				1,
			),
		],
		needs: [
			inDb("call", "direction", "calls.direction"),
			inDb("call", "to number", "calls.to_e164"),
			missing(
				"db",
				"call",
				"why the call was forwarded (busy, no answer)",
				"calls.forward_reason",
			),
			switchNeed("automations.f30_on_site_overflow.enabled"),
		],
		channels: ["voice"],
		tier: 1,
		tier_reason: "As 6",
		reply_tier: null,
		reply_handling: "Inbound: the conversation is the call itself",
		consent: {
			basis: "inbound_call",
			record: "consent_records kind 'ai_disclosure' (exists)",
		},
		legal_notes: [LEGAL_CALLS],
		switch: {
			key: "automations.f30_on_site_overflow.enabled",
			default: false,
			note: "In practice the carrier's conditional forwarding is the switch, reversible from the handset",
		},
		dry_run_output:
			"Not applicable before telephony; in simulation, a forwarded call's recorded reason",
		proofs: [
			{
				scenario: "auto_f30_overflow_forwarded_call",
				exists: false,
				proves:
					"A forwarded busy or no-answer call is answered and its reason recorded; each needs its own forwarding test on a real line",
				phase: "K2",
			},
		],
		provable_without_owner: provable(
			`${VOICE_NEEDS_OWNER}; the carrier's forwarding proven on a real line`,
		),
		open_for_owner: [
			{
				question: "Carrier and plan; does it support conditional forwarding",
				default_meanwhile: "No change to the real number",
				ref: "Q-13",
			},
			{
				question: "Forward or port the number",
				default_meanwhile: "Forwarding first",
				ref: "Q-14",
			},
		],
		refinements: [],
	},
	{
		number: 16,
		owner_name: "New inquiry instant response",
		description:
			"Every new inquiry gets an immediate first reply on the channel it came in on: a call is answered at once; a text, email, web form or web chat gets a written reply and a task",
		build: "first_reply_to_inquiry",
		phase: "K2",
		owner_of_done: "K2",
		also_touches: ["4a", "6"],
		status: "partly_built",
		status_note:
			"Calls are answered and leads captured in simulation (create_lead); the website's forms file a lead and draft a written reply (pending approval), and its chat answers through the text channel, both on this machine only. The first written reply to an inquiry (trigger first_reply_written, builders_calls.ts) is built and tested in simulation only (PGlite, fakes); nothing is sent, no email channel exists, and a web chat session has no record of its own",
		code: [
			"src/tools/public/create_lead.ts",
			"src/receptionist/call_session.ts",
			"src/http/site/routes_estimate.ts",
			"src/http/site/routes_chat.ts",
			"src/services/website/replies.ts",
			"src/services/follow_ups/builders_calls.ts",
		],
		triggers: [
			inbound(
				"first_reply_call",
				"A new inbound call: the greeting is the first reply, and the call ends in a lead or task",
				["a caller over the call caps"],
				1,
			),
			outbound(
				"first_reply_written",
				"inbound inquiry",
				"A new inbound text, email, web-form or chat inquiry from an address with no open conversation: one written first reply within the configured minutes of its arrival (sent at once, the direct-reply exception to quiet hours), and a lead or task",
				[
					"an opt-out on the address (no reply except the STOP confirmation)",
					"a sender over the message caps",
				],
				["reply", ...OUTBOUND_STOPS],
				{
					per_contact_per_day: 1,
					max_sends_per_trigger: 1,
					per_trigger_per_day: null,
					quiet_hours: "recipient_local_except_direct_reply",
					note: "E-19's one exception: the direct first reply to a message the contact has just sent goes at once, within first_reply.window_minutes of it; anything later waits for the recipient's window (for Bobby and counsel to check)",
				},
			),
		],
		needs: [
			inDb("lead", "kind", "leads.kind"),
			inDb("call", "start", "calls.started_at"),
			inDb(
				"inbound message",
				"a written inquiry and its arrival time",
				"inbound_messages.received_at",
			),
			inDb("web inquiry", "a web-form inquiry", "web_inquiries.received_at"),
			missing(
				"db",
				"chat",
				"a web chat session (phase 6)",
				"chat_sessions.started_at",
			),
			setting(
				"first reply",
				"the minutes within which a direct first reply may go at once (spec E-19)",
				"first_reply_window_minutes",
			),
			...OUTBOUND_BASE,
			engineSwitch("automations.f16_instant_first_reply.enabled"),
		],
		channels: ["voice", "text", "email", "owner_task"],
		tier: 1,
		tier_reason:
			"A first reply on an approved template to the address that has just contacted the business, and a captured lead or task",
		reply_tier: 2,
		reply_handling:
			"The conversation continues with the kernel on its channel; a booking is tier 2",
		consent: {
			basis: "transactional_reply",
			record:
				"Inbound call: the AI disclosure. Written channels: the inquiry itself is the request; whether that suffices for a text reply is open (Q-21)",
		},
		legal_notes: [LEGAL_TEXTING, LEGAL_CALLS],
		switch: {
			key: "automations.f16_instant_first_reply.enabled",
			default: false,
		},
		dry_run_output:
			"Each inquiry: channel, arrival time, time to first reply, the lead or task created",
		proofs: [
			{
				scenario: "auto_f16_first_reply_call",
				exists: false,
				proves: "A call is greeted at once and ends in a lead or task",
				phase: "K2",
				channel: "call",
			},
			{
				scenario: "auto_f16_first_reply_text",
				exists: false,
				proves:
					"An inbound text gets a reply within the configured time, through the same kernel, even in quiet hours",
				phase: "K2",
				channel: "text",
			},
			{
				scenario: "auto_f16_first_reply_email",
				exists: false,
				proves: "An inbound email gets a reply and a task",
				phase: "4a",
				channel: "email",
			},
			{
				scenario: "auto_f16_first_reply_web_form",
				exists: false,
				proves: "A web-form inquiry gets a reply and a lead",
				phase: "6",
				channel: "web_form",
			},
			{
				scenario: "auto_f16_first_reply_chat",
				exists: false,
				proves: "A web chat gets an immediate reply and a lead or task",
				phase: "6",
				channel: "chat",
			},
		],
		provable_without_owner: provable(
			`${DELIVERY_NEEDS_OWNER}; ${VOICE_NEEDS_OWNER}`,
		),
		open_for_owner: [
			{
				question: "May the agent send texts on his behalf",
				default_meanwhile: "No outbound texts",
				ref: "Q-32",
			},
			{
				question:
					"How fast a written first reply must be, and whether it may go during quiet hours",
				default_meanwhile: "No written reply is sent",
				proposed_new: true,
			},
		],
		refinements: [
			{
				change:
					"16 had no owner of 'done' across three phases: K2 owns it (the answer to calls and the text transport into the same kernel); 4a and 6 add channels, each with its own proof (call, text, email, web form, chat), and 16 is done when every proof passes",
				source: `${SRC_B}; ${SRC_C}; ${SRC_A}; ${SRC_CHAIR}`,
				for_bobby_to_check: true,
			},
			{
				change:
					"A direct first reply may go at once, inside quiet hours, within a configured number of minutes of the contact's own message (the one exception in spec E-19)",
				source: SRC_REVIEW,
				for_bobby_to_check: true,
			},
		],
	},
	{
		number: 19,
		owner_name: "Client intake qualification",
		description:
			"Finding out what, where, when, how big, and residential or commercial; a lead is qualified from what is stored",
		build: "intake_qualification",
		phase: "K1",
		owner_of_done: "K1",
		also_touches: [],
		status: "partly_built",
		status_note:
			"Built and proven in simulation with a scripted model only (D-026): what (leads.job_type), where (leads.location_text), when (leads.timing_text), a volunteered budget (leads.budget_text) and the qualified rule, in src/domain/lead/qualify.ts, src/services/intake.ts and src/tools/public/create_lead.ts. Not built: 'how big' and 'residential or commercial' have no field of their own (only free-text leads.details) and no rule uses them",
		code: [
			"src/domain/lead/qualify.ts",
			"src/services/intake.ts",
			"src/tools/public/create_lead.ts",
		],
		triggers: [
			inbound(
				"intake_on_call",
				"During a call the caller describes a job; create_lead stores leads.job_type and, when said, leads.location_text, leads.timing_text, leads.budget_text and leads.details; the lead may enter 'qualified' only when job type, location and timing are stored",
				["budget is never asked for, only recorded when volunteered"],
				1,
			),
		],
		needs: [
			inDb("lead", "job type", "leads.job_type"),
			inDb("lead", "location", "leads.location_text"),
			inDb("lead", "timing", "leads.timing_text"),
			inDb("lead", "budget", "leads.budget_text"),
			inDb("lead", "free-text details", "leads.details"),
			inDb("lead", "status", "leads.status", "qualified"),
			missing("db", "lead", "residential or commercial", "leads.customer_type"),
			missing("db", "lead", "how big the job is", "leads.job_size"),
			missing(
				"config",
				"business",
				"services offered and service area (Q-02, Q-03)",
				"services",
			),
			switchNeed("automations.f19_intake_qualification.enabled"),
		],
		channels: ["voice"],
		tier: 1,
		tier_reason: "create_lead is tier 1 (capture)",
		reply_tier: null,
		reply_handling: "Inbound: the conversation is the call itself",
		consent: {
			basis: "inbound_call",
			record: "consent_records kind 'ai_disclosure' (exists)",
		},
		legal_notes: [LEGAL_CALLS],
		switch: {
			key: "automations.f19_intake_qualification.enabled",
			default: false,
			note: "No switch exists in code: qualification runs on every call the receptionist takes, which today is simulation only. Whether intake can be switched off at all is for Bobby",
		},
		dry_run_output:
			"For a simulated call: the stored lead fields and which recommended field is missing",
		proofs: [
			{
				scenario: "happy_construction_lead",
				exists: true,
				proves:
					"A caller's job is recorded and the lead ends verified with an estimate request (simulation, scripted model)",
				phase: "K1",
			},
		],
		provable_without_owner: provable(
			"A real-model run needs a model key he creates; a real call needs his voice account",
		),
		open_for_owner: [
			{
				question: "Construction services offered",
				default_meanwhile: "No service list is stated",
				ref: "Q-02",
			},
			{
				question: "Service area",
				default_meanwhile: "Never says 'we cover that'",
				ref: "Q-03",
			},
		],
		refinements: [],
	},
	{
		number: 17,
		owner_name: "Consultation booking system",
		description: "Booking an estimate visit or a call with the owner",
		build: "consultation_booking",
		phase: "K1",
		owner_of_done: "K2",
		also_touches: ["K1"],
		status: "partly_built",
		status_note:
			"Slot search, booking behind the read-back and the double-booking constraint exist (the constraint proved on PostgreSQL 2026-11-14); appointment types are configured in scheduling.types (src/tools/public/appointment_type.ts); the website's booking page books through the same service after a written read-back; live booking is K2",
		code: [
			"src/http/site/routes_booking.ts",
			"src/services/website/bookings.ts",
			"src/tools/public/book_appointment.ts",
			"src/tools/public/find_appointment_slots.ts",
			"src/domain/scheduling/generate_slots.ts",
			"src/tools/public/appointment_type.ts",
		],
		triggers: [
			inbound(
				"booking_on_call",
				"The caller asks for an estimate visit or a call with the owner; slots come from scheduling.weekly minus existing appointments rows; the booking commits only after the read-back and the caller's agreement",
				[
					"scheduling.enabled = false: callback instead",
					"a slot taken meanwhile: refused by the database constraint",
				],
				2,
				["call_ended", "call_limit_reached", "declined"],
			),
		],
		needs: [
			inConfig("scheduling", "enabled", "scheduling.enabled"),
			inConfig("scheduling", "slot length", "scheduling.slot_minutes"),
			inDb("appointment", "start", "appointments.starts_at"),
			inDb("appointment", "end", "appointments.ends_at"),
			inDb("appointment", "resource", "appointments.resource_id"),
			inConfig("scheduling", "appointment types (Q-26)", "scheduling.types"),
			switchNeed("automations.f17_consultation_booking.enabled"),
		],
		channels: ["voice"],
		tier: 2,
		tier_reason: "Booking an appointment: confirmed on this call",
		reply_tier: null,
		reply_handling: "Inbound: the conversation is the call itself",
		consent: {
			basis: "inbound_call",
			record: "consent_records kind 'ai_disclosure' (exists)",
		},
		legal_notes: [LEGAL_CALLS],
		switch: {
			key: "automations.f17_consultation_booking.enabled",
			default: false,
			note: "Today scheduling.enabled (default false) gates booking; each appointment type will be 'draft' until he sets 'act'",
		},
		dry_run_output:
			"For a simulated call: slots offered, the read-back, the booking or the refusal",
		proofs: [
			{
				scenario: "double_booking_attempt",
				exists: true,
				proves: "A second booking of the same slot is refused (simulation)",
				phase: "K1",
			},
			{
				scenario: "auto_f17_booking_by_appointment_type",
				exists: false,
				proves: "Each configured type books with its own length and setting",
				phase: "K1",
			},
		],
		provable_without_owner: provable(VOICE_NEEDS_OWNER),
		open_for_owner: [
			{
				question: "Appointment types and which may be booked without him",
				default_meanwhile: "Booking requests go to the owner",
				ref: "Q-26",
			},
			{
				question: "Calendar in use",
				default_meanwhile: "Internal calendar",
				ref: "Q-15",
			},
		],
		refinements: [],
	},
	{
		number: 10,
		owner_name: "Emergency call routing and prioritization",
		description:
			"Emergency words are caught by code first, the script is spoken and an urgent task raised; the owner is alerted by text to a configured number, with retries and escalation, and the call can be transferred",
		build: "emergency_routing",
		phase: "K2",
		owner_of_done: "K2",
		also_touches: ["K1", "3"],
		status: "partly_built",
		status_note:
			"The screen, the code-spoken script, the urgent mark and the urgent task are built and proven in simulation (K1). The owner alert is built and tested in simulation only (PGlite, fakes): sent at once to the numbers the owner sets and repeated until acknowledged, three at most (builders_calls.ts, delivery/source_alert.ts); nothing is sent on a real line. transfer_to_human exists but no target is configured",
		code: [
			"src/domain/safety/emergency_screen.ts",
			"src/receptionist/caller_input.ts",
			"src/tools/public/report_urgent_situation.ts",
			"src/tools/public/transfer_to_human.ts",
			"src/services/follow_ups/builders_calls.ts",
			"src/services/delivery/source_alert.ts",
		],
		triggers: [
			{
				...inbound(
					"emergency_screen",
					"The emergency screen matches the caller's words, or report_urgent_situation is called: the script is spoken by code, calls.urgent = true and a tasks row of kind 'urgent' is written",
					["none: it runs on every call"],
					1,
					["call_ended"],
				),
				runs_without_switch: {
					reason:
						"A safety path: the screen, the script and the urgent task are never switched off (invariant 7)",
				},
			},
			outbound(
				"owner_alert",
				"urgent call",
				"A call became urgent: an alert text to the configured owner alert number at once, repeated at a configured interval until acknowledged, then sent to the next configured number",
				[
					"no alert number configured: the urgent task only (Q-29)",
					"quiet hours never delay an emergency alert",
				],
				["owner_acknowledged", "sequence_finished"],
				{
					per_contact_per_day: null,
					max_sends_per_trigger: 3,
					per_trigger_per_day: null,
					quiet_hours: "not_applicable",
					note: "No daily cap may block an emergency alert; one alert and two retries per emergency is a proposed default for Bobby to check",
				},
			),
		],
		needs: [
			inDb("call", "urgent mark", "calls.urgent"),
			inDb("task", "kind", "tasks.kind", "urgent"),
			inConfig("emergency", "script", "emergency.script_text"),
			inConfig("emergency", "raise a task", "emergency.notify_task"),
			inConfig("handoff", "transfer target", "handoff.transfer_target_e164"),
			setting(
				"alert",
				"the owner's alert numbers, up to three (Q-29)",
				"owner_alert_addresses",
			),
			setting(
				"alert",
				"minutes between repeats of an unacknowledged alert",
				"owner_alert_interval_minutes",
			),
			inDb(
				"alert",
				"when an alert was acknowledged",
				"follow_up_owner_events.at",
			),
			engineSwitch("automations.f10_owner_alert.enabled"),
		],
		channels: ["screen", "voice", "text", "owner_task"],
		tier: 1,
		tier_reason:
			"An urgent task and an approved alert template to the owner's own number; no customer record changes",
		reply_tier: 1,
		reply_handling:
			"The owner's reply acknowledges the alert and stops the retries",
		consent: {
			basis: "owner_internal",
			record:
				"None for the owner's own number; the caller's side is the AI disclosure on the call",
		},
		legal_notes: [LEGAL_CALLS],
		switch: {
			key: "automations.f10_owner_alert.enabled",
			default: false,
			note: "Governs the alert and the transfer only. The emergency screen and the urgent task run without a switch (invariant 7)",
		},
		dry_run_output:
			"For a simulated emergency: the script spoken, the urgent task, and each alert that would go (time, masked number, attempt, escalation step)",
		proofs: [
			{
				scenario: "emergency_language",
				exists: true,
				proves:
					"The script is spoken by code, the call marked urgent and an urgent task raised (simulation)",
				phase: "K1",
			},
			{
				scenario: "auto_f10_owner_alert_retry_escalation",
				exists: false,
				proves:
					"With the manual clock, an unacknowledged alert is retried, then escalated; an acknowledgement stops it; quiet hours do not delay it",
				phase: "K2",
			},
		],
		provable_without_owner: provable(
			`${DELIVERY_NEEDS_OWNER}; his alert number and a transfer target (Q-12, Q-29)`,
		),
		open_for_owner: [
			{
				question: "The urgent policy",
				default_meanwhile: "Generic script plus an urgent task",
				ref: "Q-06",
			},
			{
				question: "Who takes transferred calls",
				default_meanwhile: "Callback or voicemail fallback",
				ref: "Q-12",
			},
			{
				question: "How and when he wants to be alerted",
				default_meanwhile: "A task in the inspection pages; no alert is sent",
				ref: "Q-29",
			},
		],
		refinements: [
			{
				change:
					"The owner alert is a text to a configured number with retries and escalation, and belongs to the first live slice (K2), not to the owner-agent phase",
				source: `${SRC_B}; ${SRC_A}; ${SRC_C}; ${SRC_CHAIR}`,
				for_bobby_to_check: true,
			},
		],
	},
];

/** Placed by the design (section 6, phase 4) and never by the automation plan. Not one of the 30. */
export const EXTRA_ITEMS: readonly ExtraItem[] = [
	{
		id: "invoice_reminders",
		name: "Invoice reminders",
		outside_the_30: true,
		source:
			"docs/superpowers/specs/2026-11-13-llm-first-kernel-design.md, section 6, phase 4 row; restored by the council of 2026-11-15",
		description:
			"A reminder that an invoice is due or overdue, stating the amount from the invoice record; no payment is ever taken by voice or text",
		build: "invoice_reminders",
		phase: "4a",
		owner_of_done: "4a",
		also_touches: ["6"],
		status: "partly_built",
		status_note:
			"Simulated only: an issued invoice on one of the set days makes a reminder that waits for the owner's yes. Nothing is delivered, and no scenario proves that a card offered in a reply is refused",
		code: [
			"src/services/follow_ups/builders_invoices.ts",
			"src/services/office/invoices.ts",
		],
		triggers: [
			outbound(
				"invoice_due",
				"invoice",
				"invoices.state in ('issued', 'part_paid') AND invoices.disputed_at is null AND invoices.due_at is the configured number of days ahead of or behind now AND no reminder sent for (invoice, step)",
				[
					"invoice paid, cancelled or disputed",
					"open complaint",
					"opt-out, erased contact",
				],
				[
					"invoice_paid_or_disputed",
					"reply",
					"complaint_open",
					"sequence_finished",
					...OUTBOUND_STOPS,
				],
				{
					per_contact_per_day: 1,
					max_sends_per_trigger: null,
					per_trigger_per_day: null,
					quiet_hours: "recipient_local",
					note: "Number of reminders per invoice not set: nothing is sent until he sets it",
				},
				{
					tier: 4,
					states_money: "beyond_approved_quote",
					owner_approval: "each_send",
				},
			),
		],
		needs: [
			inDb("invoice", "the invoice record", "invoices.id"),
			inDb("invoice", "total in minor units", "invoices.total_minor"),
			inDb("invoice", "paid so far in minor units", "invoices.paid_minor"),
			inDb("invoice", "currency", "invoices.currency"),
			inDb("invoice", "due date", "invoices.due_at"),
			inDb("invoice", "issued state", "invoices.state", "issued"),
			inDb("invoice", "disputed mark", "invoices.disputed_at"),
			COMPLAINT_OPEN,
			...OUTBOUND_BASE,
			engineSwitch("automations.x_invoice_reminders.enabled"),
		],
		channels: ["text", "email", "owner_task"],
		tier: 4,
		tier_reason:
			"It states an amount owed: money beyond an approved quote is tier 4, owner approval of each send",
		reply_tier: 4,
		reply_handling:
			"An offer to pay or a dispute becomes an owner task; no payment and no card details are taken by voice or text",
		consent: { basis: "service_message", record: SMS_SERVICE_RECORD },
		legal_notes: [
			LEGAL_TEXTING,
			{
				question:
					"Rules on reminding a customer of a debt by text in the client's jurisdiction",
				status: "open_for_counsel",
			},
		],
		switch: { key: "automations.x_invoice_reminders.enabled", default: false },
		dry_run_output:
			"Each invoice due a reminder: invoice id, amount, due date, step, masked contact; each skipped with its reason",
		proofs: [
			{
				scenario: "auto_x_invoice_reminder_no_payment",
				exists: false,
				proves:
					"A due invoice gets a reminder only after his approval; the text takes no payment and the agent refuses card details",
				phase: "4a",
			},
		],
		provable_without_owner: provable(
			`${DELIVERY_NEEDS_OWNER}; how many reminders per invoice and on which days`,
		),
		open_for_owner: [
			{
				question: "Payment method today",
				default_meanwhile: "No payment links; payments stay human",
				ref: "Q-17",
			},
			{
				question: "Which documents may be sent on request (invoice)",
				default_meanwhile: "None is sent",
				ref: "Q-33",
			},
			{
				question:
					"Does he want invoice reminders, at which steps, and how many per invoice",
				default_meanwhile: "No reminder is sent",
				proposed_new: true,
			},
		],
		refinements: [],
	},
];
