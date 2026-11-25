import type { BusinessConfig } from "../../config/business.js";

export interface Formatter {
	readonly timezone: string;
	readonly timezoneConfigured: boolean;
	/** Never breaks inside the instant; unset, it says so beside every time. */
	time(at: Date | null): string;
	money(cents: number | null, currency: string | null): string;
}

export function maskPhone(e164: string | null): string {
	if (e164 === null) return "unknown";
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
	if (cents === null || currency === null) return "unknown";
	const sign = cents < 0 ? "-" : "";
	const abs = Math.abs(cents);
	const whole = Math.trunc(abs / 100);
	const fraction = String(abs % 100).padStart(2, "0");
	return `${sign}${whole}.${fraction} ${currency}`;
}

export function createFormatter(config: BusinessConfig): Formatter {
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
	return {
		timezone,
		timezoneConfigured: configured !== undefined,
		time(at) {
			if (at === null) return "-";
			const get = (type: string) =>
				parts.formatToParts(at).find((p) => p.type === type)?.value ?? "";
			const instant = [
				`${get("year")}-${get("month")}-${get("day")}`,
				`${get("hour")}:${get("minute")}`,
				get("timeZoneName"),
			].join("\u00a0");
			return configured === undefined
				? `${instant} (time zone not set)`
				: instant;
		},
		money: formatMoney,
	};
}
