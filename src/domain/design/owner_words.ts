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
	// records
	dtmf: "keys pressed",
	seeded: "example data",
	interrupted: "cut off",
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
};

export function ownerWords(stored: string): string {
	return Object.hasOwn(OWNER_WORDS, stored)
		? (OWNER_WORDS[stored] ?? stored)
		: stored.replaceAll("_", " ");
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

/** A sentence that names stored values: each name becomes the owner's word for it. */
export function ownerSentence(stored: string): string {
	return stored
		.replace(FACT_NAME, (name) =>
			Object.hasOwn(FACT_WORDS, name) ? (FACT_WORDS[name] ?? name) : name,
		)
		.replace(STORED_NAME, (name) =>
			name.startsWith("setting.")
				? `the setting for ${ownerWords(name.slice("setting.".length))}`
				: ownerWords(name),
		)
		.replaceAll("setting.", "the setting for ")
		.replaceAll("the next run of the engine", "the next run");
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
