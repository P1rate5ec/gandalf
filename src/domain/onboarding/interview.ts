/*
 * The guided interview: which business facts the owner is asked for, in what words, and how
 * plain words become an exact value. Pure. Words that do not parse are refused and asked again;
 * nothing is guessed. Each question carries the open question it answers
 * (docs/decisions/open_questions.md).
 */

export type AnswerKind =
	| "text"
	| "topic"
	| "timezone"
	| "country"
	| "currency"
	| "phone"
	| "languages"
	| "hours"
	| "dates";

export interface InterviewQuestion {
	readonly open_question: string;
	readonly path: string;
	readonly kind: AnswerKind;
	readonly ask: string;
	/** Shown under the question: the form the answer takes. */
	readonly form: string;
}

const topic = (
	open_question: string,
	id: string,
	ask: string,
): InterviewQuestion => ({
	open_question,
	path: `topics.${id}`,
	kind: "topic",
	ask,
	form: "in your own words, as the receptionist may say it",
});

export const INTERVIEW: readonly InterviewQuestion[] = Object.freeze([
	{
		open_question: "Q-01",
		path: "business.name",
		kind: "text",
		ask: "What is the legal name of the business?",
		form: "the name",
	},
	{
		open_question: "Q-01",
		path: "business.spoken_name",
		kind: "text",
		ask: "What name should the receptionist say?",
		form: "the name as it is said",
	},
	{
		open_question: "Q-18",
		path: "locale.default_country",
		kind: "country",
		ask: "Which country is the business in?",
		form: "the two-letter code, such as CA",
	},
	{
		open_question: "Q-04",
		path: "locale.timezone",
		kind: "timezone",
		ask: "Which time zone does the business keep?",
		form: "a name such as America/Toronto",
	},
	{
		open_question: "Q-09",
		path: "locale.currency",
		kind: "currency",
		ask: "Which currency are the prices in?",
		form: "the three-letter code, such as CAD",
	},
	{
		open_question: "Q-05",
		path: "locale.languages",
		kind: "languages",
		ask: "Which languages should calls be taken in?",
		form: "codes with commas, such as en, fr",
	},
	topic("Q-02", "services", "Which services do you offer?"),
	topic("Q-03", "service_area", "Which area do you work in?"),
	{
		open_question: "Q-04",
		path: "hours.weekly",
		kind: "hours",
		ask: "What are your opening hours?",
		form: "days and times, such as mon-fri 08:00-17:00; sat 09:00-12:00",
	},
	{
		open_question: "Q-04",
		path: "hours.closed_dates",
		kind: "dates",
		ask: "Which dates are you closed?",
		form: "dates with commas, such as 2026-12-25, 2027-01-01",
	},
	topic("Q-04", "hours", "How should the receptionist say your hours?"),
	topic("Q-06", "emergency_policy", "What is your policy for emergencies?"),
	topic("Q-07", "estimate_process", "How does an estimate work?"),
	topic("Q-11", "delivery", "What about delivery and pickup?"),
	topic("Q-17", "payment_methods", "How can customers pay?"),
	topic("Q-09", "returns", "What is your refund and returns policy?"),
	topic("Q-07", "warranty", "What warranty do you give?"),
	topic("Q-23", "privacy_contact", "Who answers questions about privacy?"),
	{
		open_question: "Q-12",
		path: "handoff.transfer_target_e164",
		kind: "phone",
		ask: "Which number should a call be transferred to?",
		form: "with the country code, such as +1 416 555 0123",
	},
]);

export type Parsed =
	| { readonly ok: true; readonly value: unknown }
	| { readonly ok: false; readonly message: string };

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const no = (message: string): Parsed => ({ ok: false, message });

function dayOf(word: string): number {
	return DAYS.findIndex((day) => word.toLowerCase().startsWith(day));
}

function time(word: string): string | undefined {
	const m = /^(\d{1,2})(?::(\d{2}))?$/.exec(word);
	if (m === null || Number(m[1]) > 23 || Number(m[2] ?? 0) > 59)
		return undefined;
	return `${String(m[1]).padStart(2, "0")}:${m[2] ?? "00"}`;
}

/** "mon-fri 8:00-17:00; sat 9-12", 24-hour times; anything else is refused. */
export function parseHours(words: string): Parsed {
	const out: { day: number; open: string; close: string }[] = [];
	for (const part of words.split(/[;\n]/)) {
		if (part.trim() === "") continue;
		const m =
			/^\s*([a-z]{3,9})(?:\s*(?:-|to)\s*([a-z]{3,9}))?\s+(\d{1,2}(?::\d{2})?)\s*(?:-|to)\s*(\d{1,2}(?::\d{2})?)\s*$/i.exec(
				part,
			);
		const from = m?.[1] === undefined ? -1 : dayOf(m[1]);
		const to = m?.[2] === undefined ? from : dayOf(m[2]);
		const open = time(m?.[3] ?? "");
		const close = time(m?.[4] ?? "");
		if (from < 0 || to < 0 || open === undefined || close === undefined)
			return no(
				`I could not read "${part.trim().slice(0, 60)}". Use a form such as mon-fri 08:00-17:00.`,
			);
		if (close <= open)
			return no("A closing time must be later than the opening time.");
		for (let day = from; ; day = (day + 1) % 7) {
			out.push({ day, open, close });
			if (day === to) break;
		}
	}
	return out.length === 0
		? no("No hours were given.")
		: { ok: true, value: out };
}

function dates(words: string): Parsed {
	const all = words.split(/[,;\s]+/).filter((word) => word !== "");
	return all.length > 0 && all.every((word) => /^\d{4}-\d{2}-\d{2}$/.test(word))
		? { ok: true, value: all }
		: no("Give dates such as 2026-12-25, with commas.");
}

/** The exact value the owner's words give, or why they give none. `today` is YYYY-MM-DD. */
export function parseAnswer(
	kind: AnswerKind,
	words: string,
	today: string,
): Parsed {
	const text = words.trim();
	if (text === "") return no("Nothing was said.");
	switch (kind) {
		case "text":
		case "timezone":
			return { ok: true, value: text };
		case "topic":
			return {
				ok: true,
				value: { answer: text, approved_by: "owner", approved_on: today },
			};
		case "country":
			return /^[a-z]{2}$/i.test(text)
				? { ok: true, value: text.toUpperCase() }
				: no("Give the two-letter code, such as CA.");
		case "currency":
			return /^[a-z]{3}$/i.test(text)
				? { ok: true, value: text.toUpperCase() }
				: no("Give the three-letter code, such as CAD.");
		case "phone": {
			const digits = text.replace(/[\s().-]/g, "");
			return /^\+[1-9]\d{6,14}$/.test(digits)
				? { ok: true, value: digits }
				: no("Give the number with + and the country code.");
		}
		case "languages": {
			const codes = text.split(/[,\s]+/).filter((code) => code !== "");
			return codes.every((code) => /^[a-z]{2}$/i.test(code))
				? { ok: true, value: codes.map((code) => code.toLowerCase()) }
				: no("Give two-letter codes with commas, such as en, fr.");
		}
		case "hours":
			return parseHours(text);
		case "dates":
			return dates(text);
	}
}
