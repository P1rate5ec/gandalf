import type { Clock } from "../../adapters/clock/port.js";
import type { BusinessConfig } from "../../config/business.js";
import type { LocalDate } from "../../domain/automations/run/local_days.js";
import {
	dayName,
	dayNameInText,
	monthName,
	parseDay,
} from "../../domain/design/moment.js";
import { html, type SafeHtml } from "./html.js";

export interface Formatter {
	readonly timezone: string;
	readonly timezoneConfigured: boolean;
	/**
	 * "Today, 11:47" in the business's own days, with the exact instant in `datetime`. Never
	 * breaks inside; with no zone set it says so beside every time.
	 */
	time(at: Date | null): SafeHtml;
	/** The same in the middle of a sentence: "today, 11:47". */
	timeInText(at: Date | null): SafeHtml;
	/** The stamp with its zone, for Details and the record of changes. */
	exact(at: Date | null): SafeHtml;
	/** The day an instant is in, for what is recorded by its day. */
	dayOf(at: Date): SafeHtml;
	/** A day as stored ("2030-01-31"), named; what is not a day is shown as it is. */
	day(stored: string | null): SafeHtml;
	/** A month as stored ("2030-01"), named. */
	month(stored: string): SafeHtml;
	money(cents: number | null, currency: string | null): string;
}

export function maskPhone(e164: string | null): string {
	if (e164 === null) return "Unknown";
	const digits = e164.replace(/\D/g, "");
	return digits.length < 4 ? "****" : `****${digits.slice(-4)}`;
}

/** Keeps the first character of the local part and the domain: `p***@example.test`. */
export function maskEmail(email: string | null): string {
	if (email === null) return "-";
	const at = email.lastIndexOf("@");
	if (at < 1) return "****";
	return `${email.slice(0, 1)}***${email.slice(at)}`;
}

export function formatMoney(
	cents: number | null,
	currency: string | null,
): string {
	if (cents === null || currency === null) return "Unknown";
	const sign = cents < 0 ? "-" : "";
	const abs = Math.abs(cents);
	const whole = Math.trunc(abs / 100);
	const fraction = String(abs % 100).padStart(2, "0");
	return `${sign}${whole}.${fraction} ${currency}`;
}

export function createFormatter(
	config: BusinessConfig,
	clock: Pick<Clock, "now">,
): Formatter {
	const configured = config.locale.timezone;
	const timezone = configured ?? "UTC";
	const parts = new Intl.DateTimeFormat("en-CA", {
		timeZone: timezone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
		timeZoneName: "short",
	});
	const read = (at: Date) => {
		const all = parts.formatToParts(at);
		return (type: string) => all.find((p) => p.type === type)?.value ?? "";
	};
	const dateOf = (get: (type: string) => string): LocalDate => ({
		y: Number(get("year")),
		m: Number(get("month")),
		d: Number(get("day")),
	});
	const today = () => dateOf(read(clock.now()));
	const instant = (at: Date, shown: string): SafeHtml =>
		html`<time datetime="${at.toISOString()}">${shown}</time>${configured === undefined ? " (time zone not set)" : ""}`;
	const named = (
		at: Date | null,
		name: (date: LocalDate, today: LocalDate) => string,
	): SafeHtml => {
		if (at === null) return html`-`;
		const get = read(at);
		return instant(
			at,
			`${name(dateOf(get), today())}, ${get("hour")}:${get("minute")}`,
		);
	};
	const day = (stored: string | null): SafeHtml => {
		if (stored === null) return html`-`;
		const date = parseDay(stored);
		return date === undefined
			? html`${stored}`
			: html`<time datetime="${stored}">${dayName(date, today())}</time>`;
	};
	return {
		timezone,
		timezoneConfigured: configured !== undefined,
		time: (at) => named(at, dayName),
		timeInText: (at) => named(at, dayNameInText),
		exact(at) {
			if (at === null) return html`-`;
			const get = read(at);
			return instant(
				at,
				[
					`${get("year")}-${get("month")}-${get("day")}`,
					`${get("hour")}:${get("minute")}`,
					get("timeZoneName"),
				].join("\u00a0"),
			);
		},
		dayOf(at) {
			const { y, m, d } = dateOf(read(at));
			const two = (n: number) => String(n).padStart(2, "0");
			return day(`${y}-${two(m)}-${two(d)}`);
		},
		day,
		month: (stored) => html`${monthName(stored) ?? stored}`,
		money: formatMoney,
	};
}
