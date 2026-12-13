// Display only. Money arrives as integer minor units with a currency; times arrive as UTC ISO
// strings and are shown in the business's timezone (from /me). Nothing here computes a price.

import type { Channel, ItemState, Money } from "../api/types";

export const LOCALE = "en-CA";

function fractionDigits(currency: string): number | null {
	try {
		return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
			.maximumFractionDigits ?? 2;
	} catch {
		return null;
	}
}

/** "$1,234.56". A malformed amount shows as "Amount unclear" rather than a guess. */
export function formatMoney(m: Money | null | undefined, locale = LOCALE): string {
	if (!m) return "Not set yet";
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

/** "in 3 hours", "in 2 days" — for approvals that run out. */
export function formatExpires(iso: string, now: Date = new Date()): string {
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
	if (phone?.trim()) return phone.trim();
	return "Unknown caller";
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
