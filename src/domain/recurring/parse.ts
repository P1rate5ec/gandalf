import { err, ok, type Result } from "../shared/result.js";
import { checkSchedule, type Nth, type RoutineSchedule } from "./schedule.js";

/**
 * Plain words to a routine (D-156): "every Monday at 8, check unpaid invoices and tell me" is
 * `{kind: "weekly", days: [1], time: "08:00"}` and the instruction "check unpaid invoices and tell
 * me". Deterministic: the same words give the same answer, and no model is asked. The schedule is
 * said once, at the start or at the end of the sentence, in either order (day then time, or time
 * then day). Anything not understood, or that could mean two things, is refused with one plain
 * question; it is never guessed. Pure.
 *
 * Times: "8 AM", "4:30 pm", "16:00", "noon". A bare hour from 7 to 11 is the morning and 12 is
 * noon (the read-back shows it, and the owner confirms it); a bare hour from 1 to 6 is asked
 * about. "Midnight" is asked about (the start or the end of the day?).
 */

export type ParseRefusal =
	| "empty"
	| "too_long"
	| "no_schedule"
	| "one_time"
	| "unsupported_repeat"
	| "which_day"
	| "which_month_day"
	| "every_or_once"
	| "no_time"
	| "ambiguous_time"
	| "midnight"
	| "bad_time"
	| "two_times"
	| "two_schedules"
	| "say_once"
	| "no_instruction"
	| "day_not_in_every_month"
	| "not_a_schedule";

export interface ParsedRoutine {
	readonly schedule: RoutineSchedule;
	readonly instruction: string;
}

export interface ParseProblem {
	readonly code: ParseRefusal;
	readonly question: string;
}

export const MAX_SENTENCE = 600;
export const MAX_INSTRUCTION = 500;

const EXAMPLE =
	"For example: every Monday at 8 AM, check unpaid invoices and tell me.";

const QUESTIONS: Readonly<Record<ParseRefusal, string>> = {
	empty: `What should I do, and when? ${EXAMPLE}`,
	too_long: `That is too long for one routine. Say it in a sentence. ${EXAMPLE}`,
	no_schedule: `When should I do this? Say the days and the time. ${EXAMPLE}`,
	one_time:
		"That sounds like a one-time thing. A routine repeats, like every Monday at 8 AM. For one time, ask your assistant for a reminder.",
	unsupported_repeat:
		"I can repeat things every day, on weekdays, on chosen days of the week, or once a month (like the 1st, or the first Monday). Which of those do you want?",
	which_day: "Which day of the week? For example: every Monday at 8 AM.",
	which_month_day:
		"Which day of the month? For example: on the 1st of every month at 9 AM, or on the first Monday of every month.",
	every_or_once:
		"Every week on that day, or only once? For a routine, say every, like: every Monday at 8 AM.",
	no_time: "What time? For example: every Monday at 8 AM.",
	ambiguous_time: "",
	midnight:
		"Midnight can mean the start or the end of a day. Say 11:59 PM or 12:01 AM instead.",
	bad_time: "I couldn't read that time. Say it like 8 AM, 4:30 PM or 16:00.",
	two_times:
		"I can do one time a day for each routine. Which time do you want?",
	two_schedules:
		"That has two different schedules in it. Say one, like: every weekday at 4 PM.",
	say_once: `I found a day or a time in two places. Say the schedule once, at the start or the end. ${EXAMPLE}`,
	no_instruction:
		"What should I do each time? For example: check unpaid invoices and tell me.",
	day_not_in_every_month: "",
	not_a_schedule: "",
};

const refuse = (
	code: ParseRefusal,
	question?: string,
): Result<never, ParseProblem> =>
	err({ code, question: question ?? QUESTIONS[code] });

// --- words --------------------------------------------------------------------------------

const DAY =
	"(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues|tue|wed|thurs|thur|thu|fri|sat|sun)s?";
const SING_DAY =
	"(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues|tue|wed|thurs|thur|thu|fri|sat|sun)";
const DAY_LIST = `${DAY}(?:\\s*(?:,\\s*and|,|and|&)\\s*${DAY})*`;
const DAY_RANGE = `${DAY}\\s*(?:to|through|thru|-|–|until)\\s*${DAY}`;
const PART = "(?:\\s+(morning|afternoon|evening|night)s?)?";
const MONTH = "(?:every|each|the|a)\\s+month";
const NTH = "(first|second|third|fourth|fifth|last|1st|2nd|3rd|4th|5th)";
const ORD = "(\\d{1,2}(?:st|nd|rd|th)|first|second|third|fourth|fifth)";
const HOUR_WORDS = [
	"one",
	"two",
	"three",
	"four",
	"five",
	"six",
	"seven",
	"eight",
	"nine",
	"ten",
	"eleven",
	"twelve",
] as const;
const HOUR_WORD = `(${HOUR_WORDS.join("|")})`;
const MERIDIEM = "(am|pm)";
const AFTER =
	"(?:\\s*o'?clock)?(?:\\s+(?:in\\s+the\\s+(morning|afternoon|evening)|at\\s+(night)|(tonight)))?";

/** 0 Sunday .. 6 Saturday, by the first three letters. */
const DAY_INDEX: Readonly<Record<string, number>> = {
	sun: 0,
	mon: 1,
	tue: 2,
	wed: 3,
	thu: 4,
	fri: 5,
	sat: 6,
};

function daysIn(text: string): number[] {
	const found = text.toLowerCase().match(new RegExp(SING_DAY, "g")) ?? [];
	return found.map((word) => DAY_INDEX[word.slice(0, 3)] ?? -1);
}

function rangeOf(text: string): number[] {
	const [from = -1, to = -1] = daysIn(text);
	const out: number[] = [];
	for (let d = from, i = 0; i < 7; d = (d + 1) % 7, i++) {
		out.push(d);
		if (d === to) break;
	}
	return out;
}

const ORDINAL_WORDS: Readonly<Record<string, number>> = {
	first: 1,
	second: 2,
	third: 3,
	fourth: 4,
	fifth: 5,
};

function dayOfMonth(word: string): number {
	const lower = word.toLowerCase();
	return ORDINAL_WORDS[lower] ?? Number.parseInt(lower, 10);
}

type Half = "am" | "pm";
const halfOf = (part: string | undefined): Half | undefined => {
	if (part === undefined) return undefined;
	return part.toLowerCase() === "morning" ? "am" : "pm";
};

// --- clauses ------------------------------------------------------------------------------

type Clause =
	| { kind: "repeat"; repeat: Repeat; half?: Half }
	| { kind: "time"; hour: number; minute: number; half?: Half; zero: boolean }
	| { kind: "half"; half: Half }
	| { kind: "refuse"; code: ParseRefusal; question?: string };

type Repeat =
	| { kind: "daily" }
	| { kind: "weekly"; days: number[] }
	| { kind: "monthly_day"; day: number }
	| { kind: "monthly_last_day" }
	| { kind: "monthly_weekday"; nth: Nth | "fifth"; weekday: number };

interface Matcher {
	readonly source: string;
	readonly make: (m: RegExpExecArray) => Clause;
}

const nthOf = (word: string): Nth | "fifth" => {
	const lower = word.toLowerCase();
	const map: Record<string, Nth | "fifth"> = {
		first: "first",
		"1st": "first",
		second: "second",
		"2nd": "second",
		third: "third",
		"3rd": "third",
		fourth: "fourth",
		"4th": "fourth",
		fifth: "fifth",
		"5th": "fifth",
		last: "last",
	};
	return map[lower] ?? "fifth";
};

const weekdayRepeat = (nth: string, day: string): Clause => ({
	kind: "repeat",
	repeat: {
		kind: "monthly_weekday",
		nth: nthOf(nth),
		weekday: daysIn(day)[0] ?? -1,
	},
});

const withHalf = (repeat: Repeat, part: string | undefined): Clause => {
	const half = halfOf(part);
	return half === undefined
		? { kind: "repeat", repeat }
		: { kind: "repeat", repeat, half };
};

/** Most particular first: "the first Monday of every month" before "Monday". */
const MATCHERS: readonly Matcher[] = [
	// first Monday of every month
	{
		source: `(?:every|each)\\s+${NTH}\\s+(${SING_DAY})(?:\\s+of\\s+${MONTH})?`,
		make: (m) => weekdayRepeat(m[1] ?? "", m[2] ?? ""),
	},
	{
		source: `(?:on\\s+)?(?:the\\s+)?${NTH}\\s+(${SING_DAY})\\s+of\\s+${MONTH}`,
		make: (m) => weekdayRepeat(m[1] ?? "", m[2] ?? ""),
	},
	{
		source: `monthly\\s+on\\s+the\\s+${NTH}\\s+(${SING_DAY})`,
		make: (m) => weekdayRepeat(m[1] ?? "", m[2] ?? ""),
	},
	// the last day of every month
	{
		source: `(?:on\\s+)?(?:the\\s+)?last\\s+day\\s+of\\s+${MONTH}|(?:every|each)\\s+last\\s+day\\s+of\\s+the\\s+month|monthly\\s+on\\s+the\\s+last\\s+day`,
		make: () => ({ kind: "repeat", repeat: { kind: "monthly_last_day" } }),
	},
	// the 15th of every month
	{
		source: `(?:on\\s+)?(?:the\\s+)?${ORD}(?:\\s+day)?\\s+of\\s+${MONTH}`,
		make: (m) => monthDay(m[1] ?? ""),
	},
	{
		source: `(?:(?:every|each)\\s+month|monthly)\\s+on\\s+(?:the\\s+)?${ORD}`,
		make: (m) => monthDay(m[1] ?? ""),
	},
	{
		source: `(?:every|each)\\s+${ORD}(?:\\s+day)?\\s+of\\s+(?:the|every|each)\\s+month`,
		make: (m) => monthDay(m[1] ?? ""),
	},
	{
		source: `(?:(?:on\\s+)?day\\s+(\\d{1,2})\\s+of\\s+${MONTH}|(?:(?:every|each)\\s+month|monthly)\\s+on\\s+day\\s+(\\d{1,2}))`,
		make: (m) => monthDay(m[1] ?? m[2] ?? ""),
	},
	// every 15th (review F-11, D-161): a day of the month, when no unit follows ("every 2nd week" is
	// refused above as a repeat that is not supported)
	{
		source: `(?:every|each)\\s+(\\d{1,2}(?:st|nd|rd|th))(?!\\s+(?:days?|weeks?|months?|years?|hours?|minutes?|${SING_DAY}s?)\\b)`,
		make: (m) => monthDay(m[1] ?? ""),
	},
	// weekdays and weekends
	{
		source: `(?:(?:every|each)\\s+(?:weekday|work\\s?day|business\\s+day)|(?:on\\s+)?(?:weekdays|workdays|business\\s+days))${PART}`,
		make: (m) => withHalf({ kind: "weekly", days: [1, 2, 3, 4, 5] }, m[1]),
	},
	{
		source: `(?:(?:every|each)\\s+weekend(?:\\s+day)?|(?:on\\s+)?weekends)${PART}`,
		make: (m) => withHalf({ kind: "weekly", days: [0, 6] }, m[1]),
	},
	// every day
	{
		source: `(?:(?:every|each)\\s+(?:single\\s+)?day(?:\\s+of\\s+the\\s+week)?|daily)${PART}`,
		make: (m) => withHalf({ kind: "daily" }, m[1]),
	},
	{
		source: "(?:every|each)\\s+(morning|afternoon|evening|night)",
		make: (m) => withHalf({ kind: "daily" }, m[1]),
	},
	// every Monday, Mondays and Thursdays, Monday to Friday
	{
		source: `(?:(?:every|each)\\s+week\\s+on\\s+|weekly\\s+on\\s+|(?:every|each)\\s+|on\\s+)?(${DAY_RANGE})${PART}`,
		make: (m) => withHalf({ kind: "weekly", days: rangeOf(m[1] ?? "") }, m[2]),
	},
	{
		source: `(?:(?:every|each)\\s+week\\s+on\\s+|weekly\\s+on\\s+|(?:every|each)\\s+)(${DAY_LIST})${PART}`,
		make: (m) => withHalf({ kind: "weekly", days: daysIn(m[1] ?? "") }, m[2]),
	},
	{
		source: `(?:on\\s+)?(${DAY_LIST})${PART}`,
		make: (m) => {
			const words = (m[1] ?? "").toLowerCase().match(new RegExp(DAY, "g"));
			// "Mondays" repeats; "Monday" alone could be this coming one.
			return words?.every((w) => w.endsWith("s") && !/^(tues|thurs)$/.test(w))
				? withHalf({ kind: "weekly", days: daysIn(m[1] ?? "") }, m[2])
				: { kind: "refuse", code: "every_or_once" };
		},
	},
	// asked about
	{
		source: "(?:every|each)\\s+week|weekly",
		make: () => ({ kind: "refuse", code: "which_day" }),
	},
	{
		source: "(?:every|each)\\s+month|monthly",
		make: () => ({ kind: "refuse", code: "which_month_day" }),
	},
	// times
	{
		source: "(?:(?:at|@)\\s*)?(?:noon|midday|12\\s*noon)",
		make: () => ({
			kind: "time",
			hour: 12,
			minute: 0,
			half: "pm",
			zero: false,
		}),
	},
	{
		source: "(?:(?:at|@)\\s*)?midnight",
		make: () => ({ kind: "refuse", code: "midnight" }),
	},
	{
		source: `(?:at|@)\\s*(\\d{1,2})(?::(\\d{2}))?\\s*${MERIDIEM}?${AFTER}`,
		make: (m) => timeClause(m[1], m[2], m[3], m[4] ?? m[5] ?? m[6]),
	},
	{
		source: `(\\d{1,2})(?::(\\d{2}))?\\s*${MERIDIEM}${AFTER}`,
		make: (m) => timeClause(m[1], m[2], m[3], m[4] ?? m[5] ?? m[6]),
	},
	{
		source: `(\\d{1,2}):(\\d{2})${AFTER}`,
		make: (m) => timeClause(m[1], m[2], undefined, m[3] ?? m[4] ?? m[5]),
	},
	{
		source: `(?:at|@)\\s*${HOUR_WORD}(?:\\s*${MERIDIEM})?${AFTER}`,
		make: (m) =>
			timeClause(
				String(HOUR_WORDS.indexOf(m[1]?.toLowerCase() as never) + 1),
				undefined,
				m[2],
				m[3] ?? m[4] ?? m[5],
			),
	},
	{
		source: "in\\s+the\\s+(morning|afternoon|evening)|at\\s+night",
		make: (m) => ({ kind: "half", half: halfOf(m[1] ?? "night") ?? "pm" }),
	},
];

function monthDay(word: string): Clause {
	const day = dayOfMonth(word);
	if (!Number.isInteger(day) || day < 1 || day > 31)
		return { kind: "refuse", code: "which_month_day" };
	return { kind: "repeat", repeat: { kind: "monthly_day", day } };
}

function timeClause(
	hourText: string | undefined,
	minuteText: string | undefined,
	meridiem: string | undefined,
	part: string | undefined,
): Clause {
	const hour = Number.parseInt(hourText ?? "", 10);
	const minute = minuteText === undefined ? 0 : Number.parseInt(minuteText, 10);
	if (!Number.isInteger(hour) || !Number.isInteger(minute) || minute > 59)
		return { kind: "refuse", code: "bad_time" };
	const said = meridiem?.toLowerCase() as Half | undefined;
	const hinted = part === undefined ? undefined : halfOf(part);
	if (said !== undefined && hinted !== undefined && said !== hinted)
		return { kind: "refuse", code: "bad_time" };
	const half = said ?? hinted;
	return {
		kind: "time",
		hour,
		minute,
		...(half === undefined ? {} : { half }),
		zero: (hourText ?? "").length === 2 && (hourText ?? "").startsWith("0"),
	};
}

const BOUNDARY = "(?=$|[\\s,.:;!?–—-])";
const FRONT = MATCHERS.map((m) => ({
	re: new RegExp(`^(?:${m.source})${BOUNDARY}`, "i"),
	make: m.make,
}));
const BACK = MATCHERS.map((m) => ({
	re: new RegExp(`(?:^|(?<=[\\s,.:;–—-]))(?:${m.source})$`, "i"),
	make: m.make,
}));

const LEAD = /^(?:[\s,.:;–—-]+|(?:and|then|please)\b)+/i;
const TRAIL = /(?:[\s,.:;!?–—-]+|\b(?:and|then|please)$)+$/i;

/** Takes schedule clauses off the start, then off the end; what is left is the instruction. */
function takeClauses(text: string): { clauses: Clause[]; rest: string } {
	const clauses: Clause[] = [];
	let rest = text;
	for (let guard = 0; guard < 8; guard++) {
		rest = rest.replace(LEAD, "");
		const hit = firstMatch(FRONT, rest);
		if (hit === undefined) break;
		clauses.push(hit.clause);
		rest = rest.slice(hit.length);
	}
	for (let guard = 0; guard < 8; guard++) {
		rest = rest.replace(TRAIL, "");
		let hit: { clause: Clause; length: number } | undefined;
		for (const { re, make } of BACK) {
			const m = re.exec(rest);
			if (m !== null) {
				hit = { clause: make(m), length: m[0].length };
				break;
			}
		}
		if (hit === undefined) break;
		clauses.push(hit.clause);
		rest = rest.slice(0, rest.length - hit.length);
	}
	return { clauses, rest };
}

function firstMatch(
	list: readonly { re: RegExp; make: (m: RegExpExecArray) => Clause }[],
	text: string,
): { clause: Clause; length: number } | undefined {
	for (const { re, make } of list) {
		const m = re.exec(text);
		if (m !== null) return { clause: make(m), length: m[0].length };
	}
	return undefined;
}

// --- checks -------------------------------------------------------------------------------

const UNSUPPORTED =
	/\bevery\s+other\b|\bevery\s+(?:second|third|fourth|\d{1,2}(?:st|nd|rd|th))\s+(?:days?|weeks?|months?|years?)\b|\bevery\s+(?:\d+|two|three|four|five|six|few|couple(?:\s+of)?)\s+(?:days|weeks|months|hours|minutes|years)\b|\bbi-?weekly\b|\bbi-?monthly\b|\bfortnight(?:ly)?\b|\bhourly\b|\bevery\s+(?:hour|minute|year|quarter)\b|\btwice\b|\bquarterly\b|\byearly\b|\bannually\b|\bexcept\b/i;

const ONE_TIME = new RegExp(
	`\\b(?:tomorrow|tonight|today|this\\s+(?:${SING_DAY}|morning|afternoon|evening|week|month)|next\\s+(?:${SING_DAY}|week|month)|in\\s+\\d+\\s+(?:minutes|hours|days))\\b`,
	"i",
);

/** "today", "tonight" or "tomorrow" (not "tomorrow's") at either end of the instruction (F-11). */
const ONE_TIME_EDGE =
	/^(?:today|tonight|tomorrow)(?!')\b|\b(?:today|tonight|tomorrow)$/i;

/** A day or a time still in the instruction: the schedule was said in two places. */
const LEFT_OVER = new RegExp(
	`\\b(?:every|each)\\s+(?:day|weekday|weekend|week|month|morning|afternoon|evening|night|${SING_DAY})|\\b(?:daily|weekly|monthly|weekdays|weekends)\\b|\\b${SING_DAY}s\\b|(?:\\bat|@)\\s*\\d{1,2}\\b|\\b\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)\\b|\\b\\d{1,2}:\\d{2}\\b|\\bat\\s+(?:noon|midnight)\\b`,
	"i",
);

export function normalizeSentence(text: string): string {
	return text
		.normalize("NFKC")
		.replace(/[‘’ʼ]/g, "'")
		.replace(/(?<![a-z])([ap])\.\s?m\.?(?![a-z])/gi, "$1m")
		.replace(/\s+/g, " ")
		.trim();
}

function hhmm(hour: number, minute: number): string {
	return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** The time of day, or the question to ask. */
function timeOf(
	t: Extract<Clause, { kind: "time" }>,
	hint: Half | undefined,
): Result<string, ParseProblem> {
	const { hour, minute, zero } = t;
	const half = t.half ?? hint;
	if (t.half !== undefined && hint !== undefined && t.half !== hint)
		return refuse("bad_time");
	if (half !== undefined) {
		if (hour < 1 || hour > 12) {
			// "16:00 in the afternoon" says the same thing twice; 0 to 23 still reads.
			if (hour >= 13 && hour <= 23 && half === "pm")
				return ok(hhmm(hour, minute));
			return refuse("bad_time");
		}
		return ok(hhmm((hour % 12) + (half === "pm" ? 12 : 0), minute));
	}
	if (hour > 23) return refuse("bad_time");
	if (zero || hour === 0 || hour >= 13) return ok(hhmm(hour, minute));
	if (hour === 12) return ok(hhmm(12, minute));
	if (hour >= 7) return ok(hhmm(hour, minute));
	const said = minute === 0 ? `${hour}` : `${hour}:${hhmm(0, minute).slice(3)}`;
	return refuse(
		"ambiguous_time",
		`${said} in the morning or in the afternoon? Say ${said} AM or ${said} PM.`,
	);
}

function repeatOf(
	repeats: readonly Repeat[],
): Result<Repeat, ParseProblem> | undefined {
	if (repeats.length === 0) return undefined;
	if (repeats.length === 1 && repeats[0] !== undefined) return ok(repeats[0]);
	// Days said in two places ("every Monday at 9 on Tuesdays") are asked about, not merged: one
	// of them may be a slip (review F-11, D-161).
	if (repeats.every((r) => r.kind === "weekly"))
		return refuse(
			"say_once",
			"I found days in two places. Say the days once, together, like: every Monday and Tuesday at 9 AM.",
		);
	return refuse("two_schedules");
}

/** The sentence's routine, or one plain question. */
export function parseRoutine(
	text: string,
): Result<ParsedRoutine, ParseProblem> {
	const sentence = normalizeSentence(text);
	if (sentence === "") return refuse("empty");
	if (sentence.length > MAX_SENTENCE) return refuse("too_long");
	if (UNSUPPORTED.test(sentence)) return refuse("unsupported_repeat");
	const { clauses, rest } = takeClauses(sentence);
	const refused = clauses.find((c) => c.kind === "refuse");
	if (refused?.kind === "refuse") return refuse(refused.code, refused.question);
	const repeats = clauses.flatMap((c) => (c.kind === "repeat" ? [c] : []));
	const times = clauses.flatMap((c) => (c.kind === "time" ? [c] : []));
	const halves = new Set(
		clauses.flatMap((c) =>
			c.kind === "half"
				? [c.half]
				: c.kind === "repeat" && c.half
					? [c.half]
					: [],
		),
	);
	const repeat = repeatOf(repeats.map((c) => c.repeat));
	if (repeat === undefined)
		return ONE_TIME.test(sentence) ? refuse("one_time") : refuse("no_schedule");
	if (!repeat.ok) return repeat;
	const r = repeat.value;
	if (r.kind === "monthly_weekday" && r.nth === "fifth")
		return refuse(
			"which_month_day",
			"Not every month has a fifth one of each day. Do you mean the last one of the month?",
		);
	if (r.kind === "monthly_weekday" && r.weekday < 0) return refuse("which_day");
	if (r.kind === "weekly" && r.days.some((d) => d < 0))
		return refuse("which_day");
	if (times.length === 0) return refuse("no_time");
	if (times.length > 1) return refuse("two_times");
	if (halves.size > 1) return refuse("bad_time");
	const [time] = times;
	if (time === undefined) return refuse("no_time");
	const at = timeOf(time, [...halves][0]);
	if (!at.ok) return at;
	const instruction = rest
		.replace(LEAD, "")
		.replace(/^(?:to|i\s+want\s+you\s+to|can\s+you)\s+/i, "")
		.replace(TRAIL, "")
		.trim();
	if (instruction === "") return refuse("no_instruction");
	if (instruction.length > MAX_INSTRUCTION) return refuse("too_long");
	if (LEFT_OVER.test(instruction)) return refuse("say_once");
	if (ONE_TIME_EDGE.test(instruction))
		return refuse(
			"every_or_once",
			'That has a repeat and a "today", "tonight" or "tomorrow" in it. Should it happen every time, or only once? For a routine, say it without that word.',
		);
	const checked = checkSchedule(scheduleOf(r, at.value));
	if (!checked.ok) return refuse(checked.error.code, checked.error.question);
	return ok({ schedule: checked.value, instruction });
}

function scheduleOf(r: Repeat, time: string): unknown {
	switch (r.kind) {
		case "daily":
		case "monthly_last_day":
			return { kind: r.kind, time };
		case "weekly":
			return { kind: r.kind, days: r.days, time };
		case "monthly_day":
			return { kind: r.kind, day: r.day, time };
		case "monthly_weekday":
			return { kind: r.kind, nth: r.nth, weekday: r.weekday, time };
	}
}
