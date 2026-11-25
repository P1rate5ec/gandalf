import { formatPhoneForSpeech } from "../contact/phone.js";
import { formatBpsForSpeech, formatMoneyForSpeech } from "../pricing/speech.js";
import { visibleJson } from "./canonical.js";

/**
 * The words for one value of an exact payload, by code. Nothing that decides the meaning is
 * dropped: an id becomes the record it names, or is said to be on the page; a text too long to
 * say is cut and said to be cut.
 */

export interface SpokenRecord {
	/** What the id names, such as `estimate "Cedar deck" for Dana Fischer`. */
	readonly words: string;
	readonly currency?: string;
}

export interface SpeakContext {
	readonly timezone: string;
	/** The business's currency, for an amount whose payload names none. */
	readonly currency?: string;
	/** By the id (or hash) exactly as the payload holds it. */
	readonly records: ReadonlyMap<string, SpokenRecord>;
}

export const NO_CONTEXT: SpeakContext = { timezone: "UTC", records: new Map() };

const UUID_RE = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const IS_REFERENCE = new RegExp(`^(?:${UUID_RE}|[0-9a-f]{64})$`, "i");
const REFERENCES = new RegExp(`\\b(?:${UUID_RE}|[0-9a-f]{64})\\b`, "gi");
const INSTANT =
	/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})/g;
const DAY = /(?<![\w-])\d{4}-\d{2}-\d{2}(?![\w-])/g;
const SNAKE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;
const PLAIN_AMOUNT = /^\d{1,10}(?:\.\d{1,2})?$/;
const AMOUNT_KEYS: ReadonlySet<string> = new Set(["amount", "price", "cost"]);
const WEEKDAYS = [
	"Sunday",
	"Monday",
	"Tuesday",
	"Wednesday",
	"Thursday",
	"Friday",
	"Saturday",
];
const CURRENCY_WORDS: Readonly<Record<string, string>> = {
	CAD: "Canadian dollars",
	USD: "US dollars",
	EUR: "euros",
	GBP: "pounds",
};

export const MAX_TEXT = 250;
/** The words a person would receive: said whole when they can be. */
export const MAX_MESSAGE = 600;

const LONG_TEXT: ReadonlySet<string> = new Set([
	"body",
	"text",
	"items",
	"task",
	"command",
]);

export const label = (key: string): string =>
	key.replace(/_(id|minor|cents|bps|json)$/, "").replaceAll("_", " ");

export function moneyWords(
	minor: number,
	currency: string | undefined,
): string {
	const figures = formatMoneyForSpeech(minor, "XXX").replace(" XXX", "");
	return currency === undefined
		? `${figures} in the business's currency`
		: `${figures} ${CURRENCY_WORDS[currency] ?? currency}`;
}

function instantWords(written: string, timezone: string): string {
	const at = new Date(written);
	if (Number.isNaN(at.getTime())) return written;
	return `${new Intl.DateTimeFormat("en-US", {
		timeZone: timezone,
		weekday: "long",
		month: "long",
		day: "numeric",
		year: "numeric",
		hour: "numeric",
		minute: "2-digit",
	})
		.format(at)
		.replace(/ /g, " ")}${timezone === "UTC" ? " UTC" : ""}`;
}

function dayWords(written: string): string {
	const at = new Date(`${written}T00:00:00Z`);
	if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== written)
		return written;
	return new Intl.DateTimeFormat("en-US", {
		timeZone: "UTC",
		weekday: "long",
		month: "long",
		day: "numeric",
		year: "numeric",
	}).format(at);
}

/** Free text as it can be said: no id, no machine date, nothing invisible, an honest cut. */
export function textWords(
	text: string,
	ctx: SpeakContext,
	max = MAX_TEXT,
): string {
	const said = visibleJson(text.replace(/\s*\n\s*/g, " / "))
		.replace(REFERENCES, (id) => {
			const known = ctx.records.get(id)?.words;
			return known ?? "an id shown on your page";
		})
		.replace(INSTANT, (w) => instantWords(w, ctx.timezone))
		.replace(DAY, dayWords)
		.trim();
	return said.length <= max
		? said
		: `${said.slice(0, max).trimEnd()}, cut: it is ${text.length} characters, the rest is on your page`;
}

const list = (parts: readonly string[]): string =>
	parts.length <= 1
		? (parts[0] ?? "none")
		: `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

/** A JSON text (a setting, a rule set) as words. */
function parsed(text: string): unknown {
	if (!/^\s*[[{"]/.test(text)) return undefined;
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return undefined;
	}
}

/** The words for `value` under `key`. `undefined`: it has none of its own (an unknown id). */
export function valueWords(
	key: string,
	value: unknown,
	ctx: SpeakContext,
	currency: string | undefined,
	depth = 0,
): string | undefined {
	if (depth > 6) return "more, shown on your page";
	if (value === null || value === undefined || value === "") return "none";
	if (typeof value === "boolean") return value ? "yes" : "no";
	if (typeof value === "number") {
		if (Number.isSafeInteger(value) && /_(minor|cents)$/.test(key))
			return moneyWords(value, currency);
		if (Number.isInteger(value) && key.endsWith("_bps"))
			return formatBpsForSpeech(value);
		if (key === "days" && WEEKDAYS[value] !== undefined && depth > 0)
			return WEEKDAYS[value];
		return String(value);
	}
	if (typeof value === "string") {
		if (IS_REFERENCE.test(value)) return ctx.records.get(value)?.words;
		if (/_(minor|cents)$/.test(key) && /^\d{1,10}$/.test(value))
			return moneyWords(Number(value), currency);
		if (AMOUNT_KEYS.has(key) && PLAIN_AMOUNT.test(value))
			return moneyWords(Math.round(Number(value) * 100), currency);
		if (key === "channel" && value === "sms") return "text message";
		if (key === "currency") return CURRENCY_WORDS[value] ?? value;
		if (/^\+\d{8,15}$/.test(value)) return formatPhoneForSpeech(value);
		if (key.endsWith("_json") || key === "json") {
			const inner = parsed(value);
			if (inner !== undefined)
				return cutWords(
					valueWords(label(key), inner, ctx, currency, depth + 1) ?? "none",
				);
		}
		if (SNAKE.test(value)) return value.replaceAll("_", " ");
		return textWords(value, ctx, LONG_TEXT.has(key) ? MAX_MESSAGE : MAX_TEXT);
	}
	if (Array.isArray(value))
		return list(
			value.map(
				(item) =>
					valueWords(key, item, ctx, currency, depth + 1) ??
					"one shown on your page",
			),
		);
	const record = value as Record<string, unknown>;
	// A list of named facts: {name, value}.
	if (
		typeof record.name === "string" &&
		"value" in record &&
		Object.keys(record).length === 2
	)
		return `${label(record.name)} ${valueWords(record.name, record.value, ctx, currency, depth + 1) ?? "shown on your page"}`;
	const own = typeof record.currency === "string" ? record.currency : currency;
	return Object.entries(record)
		.filter(([, inner]) => inner !== "" && inner !== null)
		.map(
			([name, inner]) =>
				`${label(name)} ${valueWords(name, inner, ctx, own, depth + 1) ?? "shown on your page"}`,
		)
		.join("; ");
}

const cutWords = (said: string): string =>
	said.length <= MAX_MESSAGE
		? said
		: `${said.slice(0, MAX_MESSAGE).trimEnd()}, cut: the rest is on your page`;

export const isReference = (value: unknown): value is string =>
	typeof value === "string" && IS_REFERENCE.test(value);
