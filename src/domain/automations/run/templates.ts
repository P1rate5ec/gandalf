import { offerKindOf, type RunnableTrigger } from "./runnable.js";

/*
 * Message templates (spec E-03, E-05, E-06, E-16). A template is plain text with {{fact}}
 * placeholders. Every placeholder is a fact the trigger's builder can supply from the
 * database or a setting, and every fact a template names is required: one that is missing
 * sends nothing. A customer template names the business and says how to stop. Money words
 * are refused; a tier-4 template states money only through {{offer_amount}}.
 */

/** The trigger of the one STOP confirmation (claim_contract.ts). */
export const STOP_CONFIRMATION = "keyword_answer";
export type TemplateTrigger = RunnableTrigger | typeof STOP_CONFIRMATION;

const VISIT = ["visit_time"] as const;
const FACTS: Readonly<Record<TemplateTrigger, readonly string[]>> = {
	owner_alert: ["call_time"],
	first_reply_written: ["booking_link"],
	missed_call: ["booking_link"],
	job_event_sendable: ["job_update"],
	reminder_before_visit: VISIT,
	reminder_other_appointment_types: ["visit_time", "visit_type"],
	no_show_rebook: VISIT,
	new_lead_not_reached: [],
	estimate_day_2_5_10: ["quote_sent_date"],
	product_quote_day_2_5_10: ["product_name", "quote_sent_date"],
	hold_about_to_lapse: ["product_name", "hold_ends"],
	hold_not_gone_ahead: ["product_name"],
	review_after_completion: ["review_link"],
	check_in_after_completion: ["service_name"],
	warranty_check: ["service_name", "warranty_ends"],
	second_phase_mentioned: ["service_name"],
	yearly_maintenance: ["service_name"],
	referral_after_job: ["offer_amount"],
	announcement_run: ["announcement"],
	pre_season: ["season_name", "service_name"],
	past_customer_inactive: [],
	cold_lead_30_60_90: [],
	lapsed_buyer: [],
	job_anniversary: ["service_name"],
	repeat_customer_offer: ["offer_amount"],
	invoice_due: ["invoice_number", "amount_due", "due_date"],
	[STOP_CONFIRMATION]: [],
};

export const TEMPLATE_MAX_CHARS = 480;
export type TemplateProblem =
	| "unknown_trigger"
	| "empty"
	| "too_long"
	| "malformed_placeholder"
	| "fact_not_available"
	| "business_name_missing"
	| "stop_wording_missing"
	| "money_wording";

const PLACEHOLDER = /\{\{([a-z_]{1,40})\}\}/g;
const MONEY =
	/[$€£¥%]|\b(?:discounts?|rewards?|rebates?|coupons?|free|dollars?|cents|bucks|cad|usd|eur|gbp|percent|off\b)/i;

/** Text that states a price, a discount or an offer (E-06). */
export function statesMoney(text: string): boolean {
	return MONEY.test(text);
}

export function isTemplateTrigger(value: unknown): value is TemplateTrigger {
	return typeof value === "string" && Object.hasOwn(FACTS, value);
}

export function availableFacts(trigger: TemplateTrigger): readonly string[] {
	return ["business_name", ...FACTS[trigger]];
}

/** The facts a template names, each once, in order. */
export function factsNamed(body: string): string[] {
	return [...new Set([...body.matchAll(PLACEHOLDER)].map((m) => m[1] ?? ""))];
}

/** What is wrong with a template for a trigger; [] when the owner may approve it. */
export function templateProblems(
	trigger: string,
	body: string,
): TemplateProblem[] {
	if (!isTemplateTrigger(trigger)) return ["unknown_trigger"];
	const problems: TemplateProblem[] = [];
	if (body.trim() === "") problems.push("empty");
	if (body.length > TEMPLATE_MAX_CHARS) problems.push("too_long");
	const plain = body.replace(PLACEHOLDER, "");
	if (/[{}]/.test(plain)) problems.push("malformed_placeholder");
	const facts = factsNamed(body);
	const allowed = availableFacts(trigger);
	if (facts.some((name) => !allowed.includes(name)))
		problems.push("fact_not_available");
	if (trigger !== "owner_alert") {
		if (!facts.includes("business_name"))
			problems.push("business_name_missing");
		if (trigger !== STOP_CONFIRMATION && !/\bSTOP\b/.test(plain))
			problems.push("stop_wording_missing");
	}
	/* A reward may be mentioned only where an approved policy stands behind it. */
	const wording = offerKindOf(trigger) === undefined ? MONEY : /[$€£¥%]|\d/;
	if (wording.test(plain)) problems.push("money_wording");
	return problems;
}

/** The body with every fact in place; undefined when one it names is missing or blank. */
export function renderTemplate(
	body: string,
	facts: Readonly<Record<string, string | undefined>>,
): string | undefined {
	let missing = false;
	const out = body.replace(PLACEHOLDER, (_m, name: string) => {
		const value = Object.hasOwn(facts, name) ? facts[name] : undefined;
		if (value === undefined || value.trim() === "") {
			missing = true;
			return "";
		}
		return value;
	});
	return missing ? undefined : out;
}

/** The missed-call text with the booking page's link in it (function 26). */
export const MISSED_CALL_WITH_LINK =
	"{{business_name}}: sorry we missed your call. Choose a time here: {{booking_link}} or reply with what you need. Reply STOP to opt out.";

/** Drafts the owner may start from. Every one is unapproved until he approves it. */
export const STARTER_TEMPLATES: Readonly<Record<TemplateTrigger, string>> = {
	owner_alert:
		"Urgent call received {{call_time}}. Open the inspection pages and acknowledge it.",
	first_reply_written:
		"{{business_name}}: thank you for your message. Someone will reply to you. Reply STOP to opt out.",
	missed_call:
		"{{business_name}}: sorry we missed your call. Reply here with what you need and we will get back to you. Reply STOP to opt out.",
	job_event_sendable:
		"{{business_name}}: an update on your job: {{job_update}}. Reply STOP to opt out.",
	reminder_before_visit:
		"{{business_name}}: a reminder of our visit on {{visit_time}}. Reply if that no longer works. Reply STOP to opt out.",
	reminder_other_appointment_types:
		"{{business_name}}: a reminder of your {{visit_type}} on {{visit_time}}. Reply if that no longer works. Reply STOP to opt out.",
	no_show_rebook:
		"{{business_name}}: we missed each other on {{visit_time}}. Would you like another time? Reply STOP to opt out.",
	new_lead_not_reached:
		"{{business_name}}: we would like to talk about your request. When is a good time? Reply STOP to opt out.",
	estimate_day_2_5_10:
		"{{business_name}}: any questions about the estimate we sent on {{quote_sent_date}}? Reply STOP to opt out.",
	product_quote_day_2_5_10:
		"{{business_name}}: any questions about the quote for {{product_name}} we sent on {{quote_sent_date}}? Reply STOP to opt out.",
	hold_about_to_lapse:
		"{{business_name}}: your hold on {{product_name}} ends {{hold_ends}}. Reply if you want to go ahead. Reply STOP to opt out.",
	hold_not_gone_ahead:
		"{{business_name}}: do you still want {{product_name}}, which we are holding for you? Reply STOP to opt out.",
	review_after_completion:
		"{{business_name}}: thank you. If you would like to leave a review: {{review_link}} Reply STOP to opt out.",
	check_in_after_completion:
		"{{business_name}}: checking in on the {{service_name}} we finished for you. Is everything as it should be? Reply STOP to opt out.",
	warranty_check:
		"{{business_name}}: the warranty on your {{service_name}} ends {{warranty_ends}}. Would you like us to take a look first? Reply STOP to opt out.",
	second_phase_mentioned:
		"{{business_name}}: you mentioned a next phase after the {{service_name}}. Shall we talk about it? Reply STOP to opt out.",
	yearly_maintenance:
		"{{business_name}}: your {{service_name}} may be due for maintenance. Would you like a visit? Reply STOP to opt out.",
	referral_after_job:
		"{{business_name}}: do you know someone who needs work done? As a thank you: {{offer_amount}}. Reply STOP to opt out.",
	announcement_run:
		"{{business_name}}: something new: {{announcement}}. Reply STOP to opt out.",
	pre_season:
		"{{business_name}}: {{season_name}} is coming. Would you like to book {{service_name}} work? Reply STOP to opt out.",
	past_customer_inactive:
		"{{business_name}}: it has been a while since we worked together. Is there anything you need done? Reply STOP to opt out.",
	cold_lead_30_60_90:
		"{{business_name}}: are you still thinking about the work you asked us about? Reply STOP to opt out.",
	lapsed_buyer:
		"{{business_name}}: do you need anything more from us? Reply here. Reply STOP to opt out.",
	job_anniversary:
		"{{business_name}}: it has been another year since we finished your {{service_name}}. Thank you. Reply STOP to opt out.",
	repeat_customer_offer:
		"{{business_name}}: thank you for coming back to us. On your next job: {{offer_amount}} from us. Reply STOP to opt out.",
	invoice_due:
		"{{business_name}}: on invoice {{invoice_number}}, {{amount_due}} is open; its due day is {{due_date}}. Any question? Reply here. Reply STOP to opt out.",
	[STOP_CONFIRMATION]:
		"{{business_name}}: you are opted out and will get no more messages from us.",
};
