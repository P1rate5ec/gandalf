/*
 * Opening hours as websites write them, read into the business file's `hours.weekly` (D-164).
 * Pure and fail closed: a day named anywhere that no reading covers, a time that could be morning
 * or evening ("9-5" with no am or pm and no 24-hour clock), "24 hours", "by appointment" or a
 * closing time before the opening time makes the whole reading nothing, and the hours stay
 * unknown. Day 0 is Sunday, as in the business file.
 */

export interface WeeklyHours {
	readonly day: number;
	readonly open: string;
	readonly close: string;
}

const DAY_WORDS: ReadonlyArray<readonly [RegExp, number]> = [
	[/^sun/, 0],
	[/^mon/, 1],
	[/^tue/, 2],
	[/^wed/, 3],
	[/^thu/, 4],
	[/^fri/, 5],
	[/^sat/, 6],
];

// A day, its short forms, and its plural ("Tuesdays"), so no day a page names goes unseen.
const DAY =
	"(?:mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)s?\\.?";
const DAY_GROUP = `(?:weekdays|weekends|daily|every\\s+day|7\\s+days(?:\\s+a\\s+week)?|${DAY}(?:\\s*(?:-|,|&|and|/)\\s*${DAY})*)`;
const TIME = "(?:\\d{1,2}(?::\\d{2})?\\s*(?:am|pm|a\\.m\\.?|p\\.m\\.?)?)";
const OPEN_LINE = new RegExp(
	`\\b(${DAY_GROUP})\\s*:?\\s*(${TIME})\\s*-\\s*(${TIME})`,
	"g",
);
const CLOSED_LINE = new RegExp(`\\b(${DAY_GROUP})\\s*:?\\s*closed`, "g");
const ANY_DAY = new RegExp(
	`\\b${DAY}\\b|\\bweekdays\\b|\\bweekends\\b|\\bdaily\\b`,
	"g",
);

function dayNumber(word: string): number {
	const w = word.replace(/\.$/, "");
	for (const [pattern, n] of DAY_WORDS) if (pattern.test(w)) return n;
	return -1;
}

/** The days a group names, Monday to Sunday order kept as written; undefined when unreadable. */
function daysOf(group: string): number[] | undefined {
	const g = group.trim();
	if (g === "weekdays") return [1, 2, 3, 4, 5];
	if (g === "weekends") return [6, 0];
	if (/^(?:daily|every\s+day|7\s+days)/.test(g)) return [0, 1, 2, 3, 4, 5, 6];
	const out: number[] = [];
	const tokens = g
		.split(/\s*(,|&|and|\/)\s*/)
		.filter((t) => !/^(,|&|and|\/)$/.test(t));
	for (const token of tokens) {
		const range = token.split(/\s*-\s*/);
		const from = dayNumber(range[0] ?? "");
		const to = range.length === 2 ? dayNumber(range[1] ?? "") : from;
		if (from < 0 || to < 0 || range.length > 2) return undefined;
		for (let day = from; ; day = (day + 1) % 7) {
			out.push(day);
			if (day === to) break;
		}
	}
	return out.length === 0 ? undefined : out;
}

interface Clock {
	readonly hour: number;
	readonly minute: number;
	readonly half: "am" | "pm" | undefined;
	readonly colon: boolean;
}

function clockOf(text: string): Clock | undefined {
	const m = /^(\d{1,2})(?::(\d{2}))?\s*(a|p)?/.exec(
		text.trim().replace(/\./g, ""),
	);
	if (m === null) return undefined;
	const hour = Number(m[1]);
	const minute = Number(m[2] ?? 0);
	if (minute > 59) return undefined;
	const half = m[3] === "a" ? "am" : m[3] === "p" ? "pm" : undefined;
	if (half !== undefined && (hour < 1 || hour > 12)) return undefined;
	if (half === undefined && hour > 23) return undefined;
	return { hour, minute, half, colon: m[2] !== undefined };
}

const hhmm = (hour: number, minute: number): string =>
	`${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;

const to24 = (hour: number, half: "am" | "pm"): number =>
	half === "am" ? hour % 12 : (hour % 12) + 12;

/** An opening and closing time, or undefined when it could be read two ways. */
function span(
	openText: string,
	closeText: string,
): [string, string] | undefined {
	const open = clockOf(openText);
	const close = clockOf(closeText);
	if (open === undefined || close === undefined) return undefined;
	let o: number;
	let c: number;
	if (open.half !== undefined && close.half !== undefined) {
		o = to24(open.hour, open.half);
		c = to24(close.hour, close.half);
	} else if (open.half === undefined && close.half !== undefined) {
		c = to24(close.hour, close.half);
		const same = to24(open.hour, close.half);
		o =
			same * 60 + open.minute < c * 60 + close.minute
				? same
				: to24(open.hour, "am");
		if (open.hour > 12) return undefined;
	} else if (open.half !== undefined && close.half === undefined) {
		return undefined;
	} else {
		// No am or pm: only a 24-hour clock is read ("08:00-17:00", "8-17").
		const twentyFour =
			open.hour >= 13 ||
			close.hour >= 13 ||
			(open.colon && close.colon && open.hour === 0);
		if (!twentyFour) return undefined;
		o = open.hour;
		c = close.hour;
	}
	const from = hhmm(o, open.minute);
	const until = hhmm(c, close.minute);
	return until > from ? [from, until] : undefined;
}

/** `hours.weekly` from words on a page, or undefined when any part cannot be read for sure. */
export function parseHoursText(words: string): WeeklyHours[] | undefined {
	const text = words
		.toLowerCase()
		.replace(/[–—−]/g, "-")
		.replace(/\b(?:to|through|thru|until|till)\b/g, "-")
		.replace(/\bnoon\b/g, "12pm")
		.replace(/\s+/g, " ");
	if (
		/24\s*(?:hours|hrs|\/\s*7)|by appointment|midnight|varies|seasonal/.test(
			text,
		)
	)
		return undefined;
	const covered: Array<[number, number]> = [];
	const out = new Map<string, WeeklyHours>();
	for (const m of text.matchAll(OPEN_LINE)) {
		const days = daysOf(m[1] ?? "");
		const times = span(m[2] ?? "", m[3] ?? "");
		if (days === undefined || times === undefined) return undefined;
		for (const day of days)
			out.set(`${day}`, { day, open: times[0], close: times[1] });
		covered.push([m.index, m.index + m[0].length]);
	}
	for (const m of text.matchAll(CLOSED_LINE)) {
		if (daysOf(m[1] ?? "") === undefined) return undefined;
		covered.push([m.index, m.index + m[0].length]);
	}
	for (const m of text.matchAll(ANY_DAY)) {
		const at = m.index;
		if (!covered.some(([from, to]) => at >= from && at < to)) return undefined;
	}
	if (out.size === 0) return undefined;
	return [...out.values()].sort((a, b) => a.day - b.day);
}

const SCHEMA_DAYS: Readonly<Record<string, number>> = {
	sunday: 0,
	monday: 1,
	tuesday: 2,
	wednesday: 3,
	thursday: 4,
	friday: 5,
	saturday: 6,
	su: 0,
	mo: 1,
	tu: 2,
	we: 3,
	th: 4,
	fr: 5,
	sa: 6,
};

const schemaDay = (value: unknown): number | undefined =>
	typeof value === "string"
		? SCHEMA_DAYS[value.replace(/^https?:\/\/schema\.org\//i, "").toLowerCase()]
		: undefined;

const schemaTime = (value: unknown): string | undefined => {
	if (typeof value !== "string") return undefined;
	const m = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(value.trim());
	return m === null || Number(m[1]) > 23 || Number(m[2]) > 59
		? undefined
		: `${m[1]}:${m[2]}`;
};

/**
 * schema.org's openingHoursSpecification (objects) or openingHours ("Mo-Fr 08:00-17:00"), as
 * `hours.weekly`; undefined when any entry cannot be read.
 */
export function hoursFromSchema(
	spec: unknown,
	short: unknown,
): WeeklyHours[] | undefined {
	const out = new Map<number, WeeklyHours>();
	const specs = Array.isArray(spec) ? spec : spec === undefined ? [] : [spec];
	for (const entry of specs) {
		if (entry === null || typeof entry !== "object") return undefined;
		const e = entry as Record<string, unknown>;
		const days = Array.isArray(e.dayOfWeek) ? e.dayOfWeek : [e.dayOfWeek];
		const open = schemaTime(e.opens);
		const close = schemaTime(e.closes);
		if (open === undefined || close === undefined) return undefined;
		if (open === close) continue; // schema.org's way of saying closed
		if (close < open) return undefined;
		for (const d of days) {
			const day = schemaDay(d);
			if (day === undefined) return undefined;
			out.set(day, { day, open, close });
		}
	}
	const shorts = Array.isArray(short)
		? short
		: short === undefined
			? []
			: [short];
	for (const line of shorts) {
		if (typeof line !== "string") return undefined;
		const m =
			/^\s*([A-Za-z]{2}(?:\s*[-,]\s*[A-Za-z]{2})*)\s+(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})\s*$/.exec(
				line,
			);
		if (m === null) return undefined;
		const open = schemaTime(m[2]);
		const close = schemaTime(m[3]);
		if (open === undefined || close === undefined || close <= open)
			return undefined;
		for (const part of (m[1] ?? "").split(/\s*,\s*/)) {
			const [a, b] = part.split(/\s*-\s*/);
			const from = schemaDay(a);
			const to = b === undefined ? from : schemaDay(b);
			if (from === undefined || to === undefined) return undefined;
			for (let day = from; ; day = (day + 1) % 7) {
				out.set(day, { day, open, close });
				if (day === to) break;
			}
		}
	}
	if (out.size === 0) return undefined;
	return [...out.values()].sort((a, b) => a.day - b.day);
}
