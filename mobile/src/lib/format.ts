// Display only. Money arrives as integer minor units with a currency; times arrive as UTC ISO
// strings and are shown in the business's timezone (from /me). Nothing here computes a price.

import type { Channel, ItemState, Money } from "../api/types";

export const LOCALE = "en-CA";

/**
 * The currency's own minor-unit digits (ISO 4217 as the platform's Intl data has it: CAD 2, JPY 0,
 * KWD 3), or null for a currency the platform doesn't know. Never assumed to be 2.
 */
export function minorDigits(currency: string): number | null {
	return fractionDigits(currency.toUpperCase());
}

function fractionDigits(currency: string): number | null {
	try {
		return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
	} catch {
		return null;
	}
}

/** "$1,234.56". A malformed amount shows as "Amount unclear" rather than a guess. */
export function formatMoney(m: Money | null | undefined, locale = LOCALE, missing = "Not set yet"): string {
	if (!m) return missing;
	if (!Number.isSafeInteger(m.minor) || typeof m.currency !== "string") return "Amount unclear";
	const currency = m.currency.toUpperCase();
	const digits = fractionDigits(currency);
	if (digits === null) return "Amount unclear";
	const negative = m.minor < 0;
	const abs = Math.abs(m.minor);
	const scale = 10 ** digits;
	const whole = Math.floor(abs / scale);
	const frac = abs % scale;
	// Build the decimal from integers so no float arithmetic touches the amount.
	const decimal = digits > 0 ? `${whole}.${String(frac).padStart(digits, "0")}` : `${whole}`;
	const formatted = new Intl.NumberFormat(locale, {
		style: "currency",
		currency,
		currencyDisplay: "narrowSymbol",
		minimumFractionDigits: digits,
		maximumFractionDigits: digits,
	}).format(Number(decimal));
	return negative ? `-${formatted}` : formatted;
}

function parse(iso: string): Date | null {
	const d = new Date(iso);
	return Number.isNaN(d.getTime()) ? null : d;
}

/** "9:30 a.m." in the business's zone. */
export function formatTime(iso: string, timeZone: string, locale = LOCALE): string {
	const d = parse(iso);
	if (!d) return "Time unclear";
	return new Intl.DateTimeFormat(locale, { timeZone, hour: "numeric", minute: "2-digit" }).format(d);
}

/** "Fri, Dec 12" in the business's zone. */
export function formatDay(iso: string, timeZone: string, locale = LOCALE): string {
	const d = parse(iso);
	if (!d) return "Date unclear";
	return new Intl.DateTimeFormat(locale, { timeZone, weekday: "short", month: "short", day: "numeric" }).format(d);
}

function ymd(d: Date, timeZone: string): string {
	return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

function dayNumber(d: Date, timeZone: string): number {
	return Math.round(Date.parse(`${ymd(d, timeZone)}T00:00:00Z`) / 86_400_000);
}

/** "Today 9:30 a.m.", "Yesterday 4:00 p.m.", "Tomorrow …" or "Fri, Dec 12, 9:30 a.m.". */
export function formatWhen(iso: string, timeZone: string, now: Date = new Date(), locale = LOCALE): string {
	const d = parse(iso);
	if (!d) return "Time unclear";
	const diff = dayNumber(d, timeZone) - dayNumber(now, timeZone);
	const time = formatTime(iso, timeZone, locale);
	if (diff === 0) return `Today ${time}`;
	if (diff === -1) return `Yesterday ${time}`;
	if (diff === 1) return `Tomorrow ${time}`;
	return `${formatDay(iso, timeZone, locale)}, ${time}`;
}

/** Short label for lists: a time today, else a day. */
export function formatShort(iso: string, timeZone: string, now: Date = new Date(), locale = LOCALE): string {
	const d = parse(iso);
	if (!d) return "";
	const diff = dayNumber(d, timeZone) - dayNumber(now, timeZone);
	if (diff === 0) return formatTime(iso, timeZone, locale);
	if (diff === -1) return "Yesterday";
	return new Intl.DateTimeFormat(locale, { timeZone, month: "short", day: "numeric" }).format(d);
}

/** "in 3 hours", "in 2 days" — for approvals that run out. Null: it waits until answered. */
export function formatExpires(iso: string | null, now: Date = new Date()): string {
	if (iso === null) return "Waits for you";
	const d = parse(iso);
	if (!d) return "Expiry unclear";
	const mins = Math.round((d.getTime() - now.getTime()) / 60_000);
	if (mins <= 0) return "Expired";
	if (mins < 60) return `Runs out in ${mins} min`;
	const hours = Math.round(mins / 60);
	if (hours < 48) return `Runs out in ${hours} ${hours === 1 ? "hour" : "hours"}`;
	return `Runs out in ${Math.round(hours / 24)} days`;
}

/**
 * The words shown for a message's state. A simulated send is never called "sent" (contract rule):
 * the computer only pretended to send it.
 */
export function deliveryLabel(state: ItemState | undefined): string | null {
	switch (state) {
		case "draft":
			return "Draft";
		case "awaiting_approval":
			return "Waiting for your OK";
		case "sent":
			return "Sent";
		case "simulated":
			return "Simulated, not sent";
		case "failed":
			return "Didn't send";
		default:
			return null;
	}
}

export const CHANNEL_LABEL: Record<Channel, string> = {
	call: "Call",
	sms: "Text",
	whatsapp: "WhatsApp",
	email: "Email",
	web_chat: "Web chat",
};

export function displayName(name: string | null | undefined, phone?: string | null): string {
	if (name?.trim()) return name.trim();
	if (phone?.trim()) return formatPhone(phone);
	return "Unknown caller";
}

/** "+16475550133" → "+1 647 555 0133" for North American numbers; anything else is shown as given. */
export function formatPhone(phone: string): string {
	const p = phone.trim();
	const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(p);
	return m ? `+1 ${m[1]} ${m[2]} ${m[3]}` : p;
}

export function orNotSet(v: string | null | undefined): string {
	return v?.trim() ? v : "Not set yet";
}

export function initials(name: string | null | undefined): string {
	if (!name?.trim()) return "?";
	const parts = name.trim().split(/\s+/);
	const first = parts[0]?.[0] ?? "";
	const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "";
	return (first + last).toUpperCase();
}

/** `tel:` link from a displayed number: digits and a leading plus only. */
export function telUrl(phone: string): string | null {
	const cleaned = phone.replace(/[^\d+]/g, "").replace(/(?!^)\+/g, "");
	return cleaned.replace(/\D/g, "").length >= 3 ? `tel:${cleaned}` : null;
}

function luhnOk(digits: string): boolean {
	let sum = 0;
	let double = false;
	for (let i = digits.length - 1; i >= 0; i--) {
		let n = digits.charCodeAt(i) - 48;
		if (double) {
			n *= 2;
			if (n > 9) n -= 9;
		}
		sum += n;
		double = !double;
	}
	return sum % 10 === 0;
}

/**
 * A second guard behind the server's redaction (invariant 6): anything shaped like a payment card
 * number is hidden before display. Not used on approval payloads, which must be shown byte for byte;
 * those are refused instead (see `containsCardNumber`).
 */
export function redactCards(text: string): string {
	return text.replace(/\b(?:\d[ -]?){12,18}\d\b/g, (m) => {
		const digits = m.replace(/\D/g, "");
		return digits.length >= 13 && digits.length <= 19 && luhnOk(digits) ? "[card number hidden]" : m;
	});
}

export function containsCardNumber(text: string): boolean {
	return redactCards(text) !== text;
}

/**
 * A typed amount ("1,234.5", "$80") as integer minor units of `currency`, or null when it is not a
 * plain positive amount. String work only: no float ever touches the amount. This reads what the
 * owner typed; it never computes a price.
 */
export function parseAmount(text: string, currency: string): Money | null {
	const digits = fractionDigits(currency.toUpperCase());
	if (digits === null) return null;
	const t = text
		.trim()
		.replace(/^[$€£]/, "")
		.replace(/,/g, "")
		.trim();
	const m = /^(\d{1,12})(?:\.(\d*))?$/.exec(t);
	if (!m) return null;
	const frac = m[2] ?? "";
	if (frac.length > digits) return null;
	const minor = Number(m[1]) * 10 ** digits + Number((frac + "0".repeat(digits)).slice(0, digits) || "0");
	if (!Number.isSafeInteger(minor) || minor <= 0) return null;
	return { minor, currency: currency.toUpperCase() };
}

/**
 * Minor units as the plain decimal a person types ("1234.50"), for a prefilled field, with the
 * currency's own digits (an unknown currency gives the bare integer, never a guessed /100).
 */
export function amountText(m: Money): string {
	const digits = fractionDigits(m.currency.toUpperCase()) ?? 0;
	const sign = m.minor < 0 ? "-" : "";
	const abs = Math.abs(m.minor);
	if (digits === 0) return `${sign}${abs}`;
	const scale = 10 ** digits;
	return `${sign}${Math.floor(abs / scale)}.${String(abs % scale).padStart(digits, "0")}`;
}

/** Today's date (YYYY-MM-DD) on the business's calendar. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
	return ymd(now, timeZone);
}

/** A YYYY-MM-DD plus whole days (calendar arithmetic only). */
export function addDays(day: string, days: number): string {
	const d = new Date(`${day}T12:00:00Z`);
	d.setUTCDate(d.getUTCDate() + days);
	return d.toISOString().slice(0, 10);
}

/** "Fri, Dec 12" for a YYYY-MM-DD (a calendar day, no timezone). */
export function formatYmd(day: string, locale = LOCALE): string {
	const d = parse(`${day}T12:00:00Z`);
	if (!d) return "Date unclear";
	return new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(d);
}

/** A machine word ("part_paid", "awaiting_release") as plain words ("Part paid", "Waiting for your OK"). */
const WORDS: Record<string, string> = {
	awaiting_release: "Waiting for your OK",
	pending_owner_approval: "Waiting for you",
	part_paid: "Part paid",
	in_progress: "In progress",
	e_transfer: "e-Transfer",
	bank_transfer: "Bank transfer",
	in_person: "In person",
	no_show: "No-show",
};
export function plainWord(word: string | null | undefined): string {
	if (!word) return "";
	const known = WORDS[word];
	if (known) return known;
	const w = word.replace(/_/g, " ").trim();
	return w ? w[0]!.toUpperCase() + w.slice(1) : "";
}

/** "3 min" from two ISO times; null when either is missing or unclear. */
export function formatDuration(startIso: string, endIso: string | null): string | null {
	if (!endIso) return null;
	const a = parse(startIso);
	const b = parse(endIso);
	if (!a || !b) return null;
	const secs = Math.max(0, Math.round((b.getTime() - a.getTime()) / 1000));
	if (secs < 60) return `${secs} s`;
	return `${Math.round(secs / 60)} min`;
}
