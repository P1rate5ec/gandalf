import { ordinal, type RoutineSchedule } from "./schedule.js";

/**
 * A routine in the owner's words, written by code from the stored structure (never by a model):
 * "Every Monday at 8:00 AM Toronto time: check unpaid invoices and tell me." The owner confirms
 * exactly these words before a routine is stored (invariant 3). Pure.
 */

export const DAY_NAMES = [
	"Sunday",
	"Monday",
	"Tuesday",
	"Wednesday",
	"Thursday",
	"Friday",
	"Saturday",
] as const;

/** "08:00" to "8:00 AM", "12:00" to "12:00 PM", "00:30" to "12:30 AM". */
export function timeWords(hm: string): string {
	const [h = 0, m = 0] = hm.split(":").map(Number);
	const half = h < 12 ? "AM" : "PM";
	const hour = h % 12 === 0 ? 12 : h % 12;
	return `${hour}:${String(m).padStart(2, "0")} ${half}`;
}

/** "America/Toronto" to "Toronto time", "America/St_Johns" to "St Johns time", "UTC" to "UTC". */
export function zoneWords(timezone: string): string {
	if (timezone === "UTC" || timezone === "Etc/UTC") return "UTC";
	const place = timezone.split("/").pop() ?? timezone;
	return `${place.replaceAll("_", " ")} time`;
}

/** Monday first, Sunday last, as people say a week. */
const weekOrder = (day: number): number => (day + 6) % 7;

function list(words: readonly string[]): string {
	if (words.length <= 1) return words.join("");
	return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

function dayWords(days: readonly number[]): string {
	const key = [...days].sort((a, b) => a - b).join(",");
	if (key === "1,2,3,4,5") return "Every weekday (Monday to Friday)";
	if (key === "0,6") return "Every Saturday and Sunday";
	const sorted = [...days].sort((a, b) => weekOrder(a) - weekOrder(b));
	return `Every ${list(sorted.map((d) => DAY_NAMES[d] ?? "?"))}`;
}

/** "Every Monday at 8:00 AM Toronto time". */
export function whenWords(s: RoutineSchedule, timezone: string): string {
	const at = `at ${timeWords(s.time)} ${zoneWords(timezone)}`;
	switch (s.kind) {
		case "daily":
			return `Every day ${at}`;
		case "weekly":
			return `${dayWords(s.days)} ${at}`;
		case "monthly_day":
			return `On the ${ordinal(s.day)} of every month ${at}`;
		case "monthly_last_day":
			return `On the last day of every month ${at}`;
		case "monthly_weekday":
			return `On the ${s.nth} ${DAY_NAMES[s.weekday] ?? "?"} of every month ${at}`;
	}
}

/** The instruction as one sentence's end: trimmed, no closing stop of its own. */
export function instructionWords(instruction: string): string {
	return instruction
		.trim()
		.replace(/[.!\s]+$/u, "")
		.trim();
}

/** What is stored and shown: "Every Monday at 8:00 AM Toronto time: check unpaid invoices." */
export function readBack(
	s: RoutineSchedule,
	timezone: string,
	instruction: string,
): string {
	return `${whenWords(s, timezone)}: ${instructionWords(instruction)}.`;
}

/** What the owner is asked: the read-back, then "Save?". */
export const confirmQuestion = (read_back: string): string =>
	`${read_back} Save?`;
