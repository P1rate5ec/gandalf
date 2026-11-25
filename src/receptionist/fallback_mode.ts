import {
	formatPhoneForSpeech,
	normalizeName,
	normalizePhone,
} from "../domain/contact/index.js";
import { LINES } from "./lines.js";
import type { CallAction, CallerInput } from "./types.js";

/**
 * R-13 deterministic fallback: a small explicit state machine with fixed lines and
 * no model. It collects a name and a callback number (speech or keypad), reads the
 * number back and asks for a yes/no (or 1/2). Pure: the session persists the outcome.
 */

export type FallbackState =
	| "awaiting_name"
	| "awaiting_caller_id_choice"
	| "awaiting_number"
	| "awaiting_confirm"
	| "done";

export interface FallbackCaptured {
	name?: string;
	/** E.164 when a country is known (or the caller ID was chosen), else undefined. */
	phone_e164?: string;
	/** Digits as given when no country is known. */
	phone_raw?: string;
	phone_confirmed: boolean;
}

export interface FallbackStep {
	lines: string[];
	actions: CallAction[];
	done: boolean;
}

/** Fallback inputs after which whatever was captured is saved and the call closes. */
export const MAX_FALLBACK_TURNS = 8;
const MIN_PHONE_DIGITS = 7;
const MAX_PHONE_DIGITS = 15;
/** Keys taken for a phone number: as many as a card has, so that a whole card is seen as one. */
export const COLLECT_DIGITS: CallAction = {
	kind: "collect_dtmf",
	terminator: "#",
	max_digits: 19,
};

const DIGIT_WORDS: Readonly<Record<string, string>> = {
	zero: "0",
	oh: "0",
	one: "1",
	two: "2",
	three: "3",
	four: "4",
	five: "5",
	six: "6",
	seven: "7",
	eight: "8",
	nine: "9",
};
const YES = new Set([
	"yes",
	"yeah",
	"yep",
	"yup",
	"correct",
	"right",
	"sure",
	"ok",
	"okay",
	"exactly",
]);
const NO = new Set(["no", "nope", "nah", "wrong", "incorrect", "not"]);
const NAME_LEAD_INS =
	/^(?:(?:hi|hello|hey|yes|yeah|sure|ok|okay)[,\s]+)*(?:my name is|my name's|the name is|name's|this is|it's|it is|i am|i'm|im)\s+/i;

/** The digit a spoken word stands for: own keys of DIGIT_WORDS only (H1R-3: never "constructor"). */
function digitOfWord(word: string): string | undefined {
	return Object.hasOwn(DIGIT_WORDS, word) ? DIGIT_WORDS[word] : undefined;
}

/** Digits said or typed, in order ("four one six" and "416" both count); ASCII digits only. */
export function extractDigits(text: string): string {
	let out = "";
	for (const token of text.toLowerCase().match(/\d+|[a-z]+/g) ?? []) {
		if (/^\d+$/.test(token)) out += token;
		else out += digitOfWord(token) ?? "";
	}
	return out;
}

/** Small deterministic yes/no matcher; mixed or empty answers are unclear. */
export function matchYesNo(input: CallerInput): "yes" | "no" | "unclear" {
	if (input.kind === "dtmf") {
		const digits = input.digits.replace(/[^0-9]/g, "");
		if (digits === "1") return "yes";
		if (digits === "2") return "no";
		return "unclear";
	}
	if (input.kind !== "speech") return "unclear";
	const words = input.text.toLowerCase().match(/[a-z]+/g) ?? [];
	const yes = words.some((w) => YES.has(w));
	const no = words.some((w) => NO.has(w));
	if (yes === no) return "unclear";
	return yes ? "yes" : "no";
}

/**
 * HR-3: where a spoken name ends. Before any digit character, and before the first run of two
 * or more consecutive number words (the words extractDigits reads as digits); a single number
 * word inside a name stays ("Ana Nine Lopez"). Tokens as extractDigits reads them.
 */
function nameEnd(text: string): number {
	// Any decimal digit, of any script, ends the name.
	const digit = text.search(/\p{Nd}/u);
	const end = digit < 0 ? text.length : digit;
	let runStart = -1;
	let run = 0;
	for (const match of text.slice(0, end).matchAll(/\d+|[a-z]+/gi)) {
		if (digitOfWord(match[0].toLowerCase()) === undefined) {
			run = 0;
			continue;
		}
		if (run === 0) runStart = match.index;
		run++;
		if (run >= 2) return runStart;
	}
	return end;
}

/** The caller's name from an answer; the words after where it ends are kept only in the transcript. */
function nameFrom(text: string): string | undefined {
	const stripped = text.trim().replace(NAME_LEAD_INS, "");
	const name = normalizeName(
		stripped
			.slice(0, nameEnd(stripped))
			.trim()
			.replace(/[.!?,]+$/, "")
			.trim(),
	);
	return name.ok ? name.value : undefined;
}

export class FallbackConversation {
	private state: FallbackState = "awaiting_name";
	private turns = 0;
	private readonly data: FallbackCaptured = { phone_confirmed: false };
	private candidate: { e164?: string; raw?: string } | undefined;
	/** The number last read back (the candidate it came from), for a withdrawal. */
	private lastReadBack: { e164?: string; raw?: string } | undefined;

	constructor(
		private options: {
			readonly caller_id: string | null;
			readonly default_country: string | null;
		},
	) {}

	/** The stored call row's caller ID replaces the one known at construction (H-1). */
	setCallerId(caller_id: string | null): void {
		this.options = { ...this.options, caller_id };
	}

	get currentState(): FallbackState {
		return this.state;
	}

	/** What was captured; a number not yet confirmed is included, flagged by phone_confirmed false. */
	captured(): FallbackCaptured {
		const out: FallbackCaptured = { ...this.data };
		if (out.phone_e164 === undefined && out.phone_raw === undefined) {
			if (this.candidate?.e164 !== undefined)
				out.phone_e164 = this.candidate.e164;
			else if (this.candidate?.raw !== undefined)
				out.phone_raw = this.candidate.raw;
		}
		return out;
	}

	/** HR-4 / F4: true when a number was taken as the phone (not a candidate only read back). */
	hasCapturedPhone(): boolean {
		return (
			this.data.phone_e164 !== undefined || this.data.phone_raw !== undefined
		);
	}

	/** True when a name or number was given (used to decide whether to save anything). */
	hasAnything(): boolean {
		return (
			this.data.name !== undefined ||
			this.data.phone_e164 !== undefined ||
			this.data.phone_raw !== undefined ||
			this.candidate !== undefined
		);
	}

	/** The opening lines; `apology` is the mode-specific first sentence. */
	start(apology: string): FallbackStep {
		const question = this.repeatQuestion();
		return { ...question, lines: [apology, ...question.lines] };
	}

	handle(input: CallerInput): FallbackStep {
		if (this.state === "done") return { lines: [], actions: [], done: true };
		this.turns++;
		const step = this.advance(input);
		if (step.done || this.turns < MAX_FALLBACK_TURNS) return step;
		this.closeWithCandidate();
		this.state = "done";
		return { lines: [LINES.fallback_bounded_close], actions: [], done: true };
	}

	private advance(input: CallerInput): FallbackStep {
		switch (this.state) {
			case "awaiting_name":
				return this.onName(input);
			case "awaiting_caller_id_choice":
				return this.onCallerIdChoice(input);
			case "awaiting_number":
				return this.onNumber(input);
			case "awaiting_confirm":
				return this.onConfirm(input);
			default:
				return { lines: [], actions: [], done: true };
		}
	}

	private onName(input: CallerInput): FallbackStep {
		if (input.kind === "speech") {
			const name = nameFrom(input.text);
			if (name !== undefined) this.data.name = name;
		}
		if (input.kind === "dtmf" || input.kind === "speech") {
			// Digits instead of a name: treat as the number.
			const digits = this.digitsOf(input);
			if (digits.length >= MIN_PHONE_DIGITS) return this.readBack(digits);
		}
		if (input.kind === "silence" && this.data.name === undefined) {
			return this.ask(LINES.fallback_ask_name);
		}
		return this.askForNumber();
	}

	private onCallerIdChoice(input: CallerInput): FallbackStep {
		const digits = this.digitsOf(input);
		if (digits.length >= MIN_PHONE_DIGITS) return this.readBack(digits);
		const answer = matchYesNo(input);
		if (answer === "yes" && this.options.caller_id !== null) {
			this.data.phone_e164 = this.options.caller_id;
			this.data.phone_confirmed = true;
			return this.finish();
		}
		if (answer === "no") {
			this.state = "awaiting_number";
			return this.ask(LINES.fallback_ask_number, [COLLECT_DIGITS]);
		}
		return this.ask(LINES.fallback_unclear_caller_id, [COLLECT_DIGITS]);
	}

	private onNumber(input: CallerInput): FallbackStep {
		const digits = this.digitsOf(input);
		if (digits.length >= MIN_PHONE_DIGITS) return this.readBack(digits);
		return this.ask(LINES.fallback_unclear_number, [COLLECT_DIGITS]);
	}

	private onConfirm(input: CallerInput): FallbackStep {
		const answer = matchYesNo(input);
		if (answer === "yes" && this.candidate !== undefined) {
			this.closeWithCandidate();
			this.data.phone_confirmed = true;
			return this.finish();
		}
		if (answer === "no") {
			this.candidate = undefined;
			this.state = "awaiting_number";
			return this.ask(LINES.fallback_ask_right_number, [COLLECT_DIGITS]);
		}
		const digits = this.digitsOf(input);
		if (digits.length >= MIN_PHONE_DIGITS) return this.readBack(digits);
		return this.ask(LINES.fallback_unclear_confirm);
	}

	private askForNumber(): FallbackStep {
		if (this.options.caller_id !== null) {
			this.state = "awaiting_caller_id_choice";
			return this.ask(LINES.fallback_ask_use_caller_id, [COLLECT_DIGITS]);
		}
		this.state = "awaiting_number";
		return this.ask(LINES.fallback_ask_number, [COLLECT_DIGITS]);
	}

	/**
	 * Task 13c (R13B-5): the digits last read back turned out to be part of a card number split
	 * across two answers. The candidate is dropped, and so is a number taken from it but never
	 * confirmed (the bounded close); the next question asks for the number again. True when
	 * something was withdrawn.
	 */
	withdrawReadBack(): boolean {
		const read = this.lastReadBack;
		this.lastReadBack = undefined;
		let withdrawn = false;
		if (this.candidate !== undefined) {
			this.candidate = undefined;
			withdrawn = true;
		}
		if (read !== undefined && !this.data.phone_confirmed) {
			if (read.e164 !== undefined && this.data.phone_e164 === read.e164) {
				delete this.data.phone_e164;
				withdrawn = true;
			}
			if (read.raw !== undefined && this.data.phone_raw === read.raw) {
				delete this.data.phone_raw;
				withdrawn = true;
			}
		}
		if (this.state === "awaiting_confirm") this.state = "awaiting_number";
		return withdrawn;
	}

	private readBack(digits: string): FallbackStep {
		// H1R-3: only a candidate made of digits is ever read back (or kept); anything else is
		// not a number, and the current question is asked again.
		if (!/^\d+$/.test(digits)) return this.repeatQuestion();
		const phone = normalizePhone(digits, this.options.default_country);
		this.candidate = phone.ok ? { e164: phone.value.e164 } : { raw: digits };
		this.lastReadBack = { ...this.candidate };
		this.state = "awaiting_confirm";
		return this.ask(
			LINES.fallback_read_back(
				formatPhoneForSpeech(this.candidate.e164 ?? digits),
			),
		);
	}

	private closeWithCandidate(): void {
		if (this.candidate?.e164 !== undefined)
			this.data.phone_e164 = this.candidate.e164;
		else if (this.candidate?.raw !== undefined)
			this.data.phone_raw = this.candidate.raw;
	}

	private finish(): FallbackStep {
		this.state = "done";
		return { lines: [LINES.fallback_done], actions: [], done: true };
	}

	/** The question for the current state again (after an input that was refused). */
	currentQuestion(): FallbackStep {
		return this.repeatQuestion();
	}

	private repeatQuestion(): FallbackStep {
		switch (this.state) {
			case "awaiting_caller_id_choice":
				return this.ask(LINES.fallback_ask_use_caller_id, [COLLECT_DIGITS]);
			case "awaiting_number":
				return this.ask(LINES.fallback_ask_number, [COLLECT_DIGITS]);
			case "awaiting_confirm":
				return this.ask(LINES.fallback_unclear_confirm);
			default:
				return this.ask(LINES.fallback_ask_name);
		}
	}

	private digitsOf(input: CallerInput): string {
		if (input.kind === "dtmf")
			return input.digits.replace(/[^0-9]/g, "").slice(0, MAX_PHONE_DIGITS);
		if (input.kind === "speech")
			return extractDigits(input.text).slice(0, MAX_PHONE_DIGITS);
		return "";
	}

	private ask(line: string, actions: CallAction[] = []): FallbackStep {
		return { lines: [line], actions, done: false };
	}
}
