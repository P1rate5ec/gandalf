import { addDays, type LocalDate } from "../automations/run/local_days.js";

/** How a day reads to a person: near days by name, the others by date. Pure. */

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
];

const same = (a: LocalDate, b: LocalDate): boolean =>
	a.y === b.y && a.m === b.m && a.d === b.d;

const weekday = ({ y, m, d }: LocalDate): string =>
	WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? "";

/** "Today", "Yesterday", "Tomorrow", "Tue 24 Nov", or "24 Nov 2025" in another year. */
export function dayName(date: LocalDate, today: LocalDate): string {
	if (same(date, today)) return "Today";
	if (same(date, addDays(today, -1))) return "Yesterday";
	if (same(date, addDays(today, 1))) return "Tomorrow";
	const month = MONTHS[date.m - 1] ?? "";
	return date.y === today.y
		? `${weekday(date)} ${date.d} ${month}`
		: `${date.d} ${month} ${date.y}`;
}

/** The same inside a sentence: "until today", "until Tue 24 Nov". */
export const dayNameInText = (date: LocalDate, today: LocalDate): string =>
	dayName(date, today).replace(/^(?:Today|Yesterday|Tomorrow)$/, (name) =>
		name.toLowerCase(),
	);

/** A day on its own as stored ("2030-01-31"); undefined when it is not a day. */
export function parseDay(stored: string): LocalDate | undefined {
	const [, y, m, d] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(stored) ?? [];
	const date = { y: Number(y), m: Number(m), d: Number(d) };
	const back = new Date(Date.UTC(date.y, date.m - 1, date.d));
	return back.getUTCMonth() + 1 === date.m && back.getUTCDate() === date.d
		? date
		: undefined;
}

/** "Nov 2026" for a stored "2026-11"; undefined when it is not a month. */
export function monthName(stored: string): string | undefined {
	const [, y, m] = /^(\d{4})-(\d{2})$/.exec(stored) ?? [];
	const name = MONTHS[Number(m) - 1];
	return name === undefined ? undefined : `${name} ${y}`;
}
