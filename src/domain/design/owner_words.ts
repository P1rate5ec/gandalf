/**
 * The owner's words. A stored value is shown in the owner's words when it is listed here, and
 * otherwise only loses its underscores. The banned list is what no page may show outside its
 * Details block; a test reads every preview page against it.
 */
export const OWNER_WORDS: Readonly<Record<string, string>> = {
	// how a call ended
	caller_hangup: "caller hung up",
	assistant_hangup: "receptionist ended the call",
	limit_reached: "reached the call limit",
	provider_failure: "a phone or voice service failed",
	internal_failure: "our system failed",
	// what waits
	pending_owner_approval: "waiting for your yes",
	pending_approval: "waiting for your yes",
	awaiting_release: "waiting for your yes",
	waiting_approval: "waiting for your yes",
	waiting_owner: "waiting for your answer",
	over_budget: "stopped at its limit",
	// visits and tasks
	estimate_scheduled: "estimate visit booked",
	no_show: "missed visit",
	review_unverified: "check details",
	message_approval: "message to approve",
	offer_review: "offer to look at",
	// prices discussed
	superseded: "replaced",
	escalate: "passed to you",
	accept: "within your rules",
	counter: "counter-offer",
	reject: "turned down",
	disabled: "negotiation off",
	// consent
	not_applicable: "does not apply",
	not_asked: "not asked",
	// who did it
	owner: "you",
	system: "this system",
	// records
	dtmf: "keys pressed",
	seeded: "example data",
	interrupted: "cut off",
	sms: "text message",
	e_transfer: "e-transfer",
	// messages
	prepared: "waiting for your yes",
	queued: "waiting to go",
	queued_already: "already waiting to go",
	unknown_trigger: "not a kind of message we know",
	per_trigger_per_day: "messages of one kind a day",
	cross_function_per_contact_per_day: "messages to one person a day",
	estimate_day_2_5_10: "estimate follow-up, days 2, 5 and 10",
	product_quote_day_2_5_10: "quote follow-up, days 2, 5 and 10",
	cold_lead_30_60_90: "quiet lead, days 30, 60 and 90",
	owner_alert: "urgent call, alert to you",
	first_reply_written: "first reply to a message",
	job_event_sendable: "news about a job",
	reminder_other_appointment_types:
		"reminder before a pickup, delivery or call",
	no_show_rebook: "missed visit, book again",
	hold_about_to_lapse: "hold about to end",
	hold_not_gone_ahead: "hold that did not go ahead",
	second_phase_mentioned: "follow-up date of a job",
	announcement_run: "announcement",
	// settings, as a sentence names them
	owner_alert_addresses: "your alert numbers",
	owner_alert_interval_minutes: "minutes between alerts to you",
	missed_call_wait_minutes: "minutes to wait after a missed call",
	reminder_offsets_minutes: "how long before a visit to remind",
	no_show_wait_minutes: "minutes to wait after a missed visit",
	lead_wait_minutes: "minutes to wait after a new lead",
	lead_second_wait_minutes: "minutes to wait before a lead's second message",
	lead_follow_up_max_sends: "most messages to a new lead",
	hold_wait_minutes: "minutes to wait after a hold",
	hold_notice_minutes: "minutes before a hold ends",
	review_wait_minutes: "minutes to wait before asking for a review",
	referral_wait_minutes: "minutes to wait before asking for a referral",
	check_in_days: "days to wait before checking in",
	reactivation_days: "days before a past customer counts as quiet",
	lapsed_buyer_days: "days before a buyer counts as quiet",
	repeat_customer_min_jobs: "how many jobs make a repeat customer",
	repeat_offer_window_days: "days an offer to a repeat customer holds",
	sendable_job_events: "which news about a job may go out",
	invoice_reminder_days: "days to remind about an invoice",
	first_reply_window_minutes: "minutes to answer a first message",
	cancellation_task_wait_minutes: "minutes to wait after a cancelled visit",
	stale_after_days: "days after which a message is too late",
};

export function ownerWords(stored: string): string {
	return Object.hasOwn(OWNER_WORDS, stored)
		? (OWNER_WORDS[stored] ?? stored)
		: stored.replaceAll("_", " ");
}

/** A name the program stores ("caller_hangup"). A person's own text is hardly ever one. */
const PROGRAM_NAME = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

export const sentenceCase = (own: string): string =>
	own.slice(0, 1).toUpperCase() + own.slice(1);

/**
 * A stored name where it stands alone, as a value, a link or a pill: in the owner's words and
 * in sentence case. Only for the program's own names; anything else keeps its own case.
 */
export function ownerLabel(stored: string): string {
	return PROGRAM_NAME.test(stored)
		? sentenceCase(ownerWords(stored))
		: ownerWords(stored);
}

const STORED_NAME = /\b(?:setting\.)?[a-z0-9]+(?:_[a-z0-9]+)+\b/g;

/** Places in the business file a sentence may name. */
const FACT_WORDS: Readonly<Record<string, string>> = {
	"business.name": "the business name",
	"hours.weekly": "the opening hours",
	"hours.closed_dates": "the closed days",
	"limits.max_calls_per_number_per_day": "the most calls to one number a day",
	"locale.timezone": "the time zone",
};
const FACT_NAME = /\b[a-z]+\.[a-z_]+\b/g;

/**
 * What the services write about the owner, as it is said to him. Whole phrases only: a sentence
 * rewritten word by word comes out wrong, and a refusal may quote what somebody typed.
 */
const TO_OWNER: readonly (readonly [string, string])[] = [
	[
		"The owner states each price, or imports the file on the price book page.",
		"State each price, or import the file on the price book page.",
	],
	["Ask the owner for it.", "State it."],
	["Ask the owner whether it is taxed.", "Say whether it is taxed."],
	["the owner approves it first", "you approve it first"],
	["which the owner decides", "which you decide"],
	["is the owner's to say", "is yours to say"],
	["unless their own words say", "unless your own words say"],
	["in the owner's own words", "in your own words"],
	["waits for the owner's release", "waits for your release"],
	["the owner's yes", "your yes"],
	["an amount the owner stated", "an amount you stated"],
	["what the owner said", "what you said"],
	["run the owner approved", "run you approved"],
	["a task for the owner", "a task for you"],
];

/** A sentence of a service, said to the owner; a name in it stays as it is. */
export function toOwner(stored: string): string {
	return TO_OWNER.reduce(
		(text, [about, to]) => text.replaceAll(about, to),
		stored,
	);
}

/** A sentence that names stored values: each name becomes the owner's word for it. */
export function ownerSentence(stored: string): string {
	const named = stored
		.replace(FACT_NAME, (name) =>
			Object.hasOwn(FACT_WORDS, name)
				? (FACT_WORDS[name] ?? name)
				: name.startsWith("topics.")
					? `your answer about ${ownerWords(name.slice("topics.".length))}`
					: name,
		)
		.replace(STORED_NAME, (name) =>
			name.startsWith("setting.")
				? `the setting for ${ownerWords(name.slice("setting.".length))}`
				: ownerWords(name),
		)
		.replaceAll("setting.", "the setting for ")
		.replaceAll("the next run of the engine", "the next run");
	return toOwner(named);
}

export interface BannedWord {
	readonly word: string;
	readonly pattern: RegExp;
}

const whole = (word: string, pattern = word): BannedWord => ({
	word,
	pattern: new RegExp(`\\b(?:${pattern})\\b`, "i"),
});

/** A stored name written with underscores: never on a page as text. */
export const SNAKE_CASE = /\b[a-z0-9]+(?:_[a-z0-9]+)+\b/i;

export const BANNED_WORDS: readonly BannedWord[] = [
	// "Turn off" and "Turn reminders off" are the verb; a turn of a call is not shown.
	{
		word: "turn",
		pattern: /\bturns?\b(?!(?:\s+\w+){0,3}\s+(?:on|off)\b)/i,
	},
	whole("tool call", "tool calls?"),
	whole("tool invocation", "tool invocations?"),
	whole("invocation", "invocations?"),
	whole("outbox"),
	whole("inspection"),
	whole("read-only", "read[- ]only"),
	whole("dry run", "dry[- ]runs?"),
	whole("engine", "engines?"),
	whole("queue", "queues?|queued"),
	whole("trigger", "triggers?|triggered"),
	whole("payload", "payloads?"),
	whole("sha-256", "sha-?256"),
	whole("tier", "tiers?"),
	whole("allow-listed", "allow-?list(?:ed)?"),
	whole("kill switch", "kill switch(?:es)?"),
	whole("session", "sessions?"),
	whole("provider", "providers?"),
	whole("audit", "audits?"),
	whole("token", "tokens?"),
	whole("policy version", "policy versions?"),
	whole("negotiation event", "negotiation events?"),
	whole("pnpm"),
	whole("utc"),
	whole("copper"),
	whole("mint"),
	whole("undefined"),
	whole("null"),
];
