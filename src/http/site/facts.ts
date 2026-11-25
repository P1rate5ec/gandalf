import type { BusinessConfig } from "../../config/business.js";
import {
	type AppointmentType,
	configuredTypes,
} from "../../domain/scheduling/index.js";
import { schedulingRules } from "../../services/booking.js";

/*
 * What the website may say, read from the business configuration and nowhere else. A fact that
 * is not configured is undefined or empty here, and the pages then leave it out.
 */

export interface Topic {
	readonly id: string;
	readonly label: string;
	readonly answer: string;
}

export interface DayHours {
	readonly day: string;
	readonly times: readonly string[];
}

export interface SiteFacts {
	readonly name: string | undefined;
	readonly legal_name: string | undefined;
	readonly tagline: string | undefined;
	readonly services: readonly { name: string; summary?: string | undefined }[];
	readonly areas: readonly string[];
	readonly hours: readonly DayHours[];
	readonly topics: ReadonlyMap<string, Topic>;
	readonly phone: string | undefined;
	readonly email: string | undefined;
	readonly address: string | undefined;
	readonly timezone: string | undefined;
	/** The kinds of visit offered; none when the business has no appointment types. */
	readonly visit_types: readonly {
		type: AppointmentType;
		mode: "act" | "draft";
	}[];
	/** True when at least one kind of visit can be chosen from real times. */
	readonly can_choose_times: boolean;
}

const DAYS = [
	"Sunday",
	"Monday",
	"Tuesday",
	"Wednesday",
	"Thursday",
	"Friday",
	"Saturday",
] as const;
/** Monday first, as a week is read. */
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

/** "08:30" to "8:30 AM", "17:00" to "5 PM". */
export function clockWords(time: string): string {
	const hour = Number(time.slice(0, 2));
	const minute = time.slice(3);
	const twelve = hour % 12 === 0 ? 12 : hour % 12;
	const half = hour < 12 ? "AM" : "PM";
	return minute === "00" ? `${twelve} ${half}` : `${twelve}:${minute} ${half}`;
}

function hoursOf(config: BusinessConfig): DayHours[] {
	const weekly = config.hours?.weekly ?? [];
	if (weekly.length === 0) return [];
	return DAY_ORDER.map((day) => ({
		day: DAYS[day],
		times: weekly
			.filter((window) => window.day === day)
			.sort((a, b) => a.open.localeCompare(b.open))
			.map((w) => `${clockWords(w.open)} to ${clockWords(w.close)}`),
	}));
}

function labelOf(id: string): string {
	const words = id.replaceAll("_", " ");
	return words.charAt(0).toUpperCase() + words.slice(1);
}

/** "+14165550100" to "(416) 555-0100"; any other country as it is stored. */
export function phoneWords(e164: string): string {
	const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164);
	return m === null ? e164 : `(${m[1]}) ${m[2]}-${m[3]}`;
}

export function siteFacts(config: BusinessConfig): SiteFacts {
	const { website, scheduling } = config;
	const types = configuredTypes(scheduling.types);
	return {
		name: config.business.spoken_name ?? config.business.name,
		legal_name: config.business.name,
		tagline: website.tagline,
		services: website.services,
		areas: website.areas,
		hours: hoursOf(config),
		topics: new Map(
			Object.entries(config.topics).map(([id, topic]) => [
				id,
				{ id, label: labelOf(id), answer: topic.answer },
			]),
		),
		phone: website.contact.phone_e164,
		email: website.contact.email,
		address: website.contact.address,
		timezone: config.locale.timezone,
		visit_types: types.map((type) => ({
			type,
			mode: scheduling.types[type]?.mode ?? "draft",
		})),
		can_choose_times:
			types.length === 0
				? schedulingRules(config).ok
				: types.some((type) => schedulingRules(config, type).ok),
	};
}
