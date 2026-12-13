import { CLOSINGS, extractFeatures, tokens } from "./extract.js";
import type { StyleParts } from "./profile.js";
import { inVocabulary } from "./vocabulary.js";

/*
 * Putting a style on words that code wrote (D-155). Only these changes are made: a greeting at the
 * start, a sign-off at the end (before "Reply STOP to opt out."), and contractions made or spelled
 * out. Nothing is taken away: no fact, number, date, price, link or placeholder is touched, and a
 * result whose numbers, placeholders or STOP wording differ from the words it came from is not used.
 * The result is a draft like any other: it waits for the owner's yes to its exact bytes.
 */

export type Change = "greeting" | "sign_off" | "contractions" | "full_forms";

export const CHANGE_WORDS: Readonly<Record<Change, string>> = {
	greeting: "Added your greeting",
	sign_off: "Added your sign-off",
	contractions: "Used short forms (we'll, don't)",
	full_forms: "Spelled out short forms (we will, do not)",
};

export interface Styled {
	readonly body: string;
	readonly changes: readonly Change[];
	/** Words in it the owner avoids; shown, never changed by code. */
	readonly avoided: readonly string[];
}

export interface ApplyOptions {
	readonly channel: "sms" | "email";
	/** The customer's first name for "{name}" in the greeting; absent: the name is left out. */
	readonly first_name?: string | null;
	/** A message template: "{{business_name}}: " stays first and nothing may pass `max_chars`. */
	readonly template?: boolean;
	readonly max_chars?: number;
}

const PAIRS: readonly (readonly [string, string])[] = [
	["do not", "don't"],
	["does not", "doesn't"],
	["did not", "didn't"],
	["is not", "isn't"],
	["are not", "aren't"],
	["was not", "wasn't"],
	["were not", "weren't"],
	["will not", "won't"],
	["cannot", "can't"],
	["could not", "couldn't"],
	["would not", "wouldn't"],
	["should not", "shouldn't"],
	["we will", "we'll"],
	["you will", "you'll"],
	["I will", "I'll"],
	["we are", "we're"],
	["you are", "you're"],
	["I am", "I'm"],
	["let us", "let's"],
];

const SMS_SEGMENT = 160;
const STOP_LINE = /(\s*)(Reply STOP to opt out\.?|Text STOP to opt out\.?)\s*$/;
const PREFIX = /^(\{\{business_name\}\}:\s+)/;

const caseLike = (model: string, word: string) =>
	/^\p{Lu}/u.test(model) ? word.charAt(0).toUpperCase() + word.slice(1) : word;

function swap(text: string, from: string, to: string): string {
	const pattern = new RegExp(
		`(?<![\\p{L}'{])${from.replace(/ /g, "\\s+").replace(/'/g, "['’]")}(?![\\p{L}'}])`,
		"giu",
	);
	return text.replace(pattern, (found: string) =>
		from === "I am" || from === "I will" || from.startsWith("I'")
			? to
			: caseLike(found, to),
	);
}

function contract(text: string): string {
	return PAIRS.reduce((t, [full, short]) => swap(t, full, short), text);
}
function expand(text: string): string {
	return PAIRS.reduce((t, [full, short]) => swap(t, short, full), text);
}

/** The parts a style may not change: digits, placeholders, and the STOP wording. */
function fixedParts(text: string): string {
	const digits = (text.match(/\p{N}+/gu) ?? []).join(",");
	const holes = (text.match(/\{\{[a-z_]+\}\}/g) ?? []).join(",");
	const stops = (text.match(/\bSTOP\b/g) ?? []).length;
	return `${digits}|${holes}|${stops}`;
}

const cleanName = (name: string | null | undefined): string | null => {
	const first = (name ?? "").trim().split(/\s+/)[0] ?? "";
	return /^\p{L}[\p{L}'-]{0,29}$/u.test(first) ? first : null;
};

/** The greeting as it is written in a message: "{name}" filled, or left out with its space. */
export function greetingWords(
	greeting: string,
	first_name: string | null | undefined,
): string {
	const name = cleanName(first_name);
	const filled =
		name === null
			? greeting.replace(/\s*\{name\}/g, "")
			: greeting.replace(/\{name\}/g, name);
	return filled.replace(/\s+([,!.:])/g, "$1").trim();
}

function startsWithGreeting(text: string): boolean {
	return extractFeatures(text).greeting !== null;
}

function endsWithClosing(text: string): boolean {
	const lower = text.trim().toLowerCase();
	const tail = lower.slice(-80);
	return CLOSINGS.some((c) =>
		new RegExp(`(?:^|[.!?\\n,]\\s*)${c}\\b[^.!?\\n]*[.!]?$`).test(tail),
	);
}

/** The first word may be lowered after "Hi John," when it is a common word, not a name. */
function joinAfterGreeting(
	greeting: string,
	rest: string,
	channel: "sms" | "email",
): string {
	if (channel === "email") return `${greeting}\n\n${rest}`;
	const first = tokens(rest)[0] ?? "";
	const lowerable =
		/[,—-]$/.test(greeting) &&
		first !== "I" &&
		!first.startsWith("I'") &&
		/^\p{Lu}[\p{Ll}']*$/u.test(first) &&
		inVocabulary(first.toLowerCase()) &&
		rest.startsWith(first);
	return `${greeting} ${lowerable ? first.toLowerCase() + rest.slice(first.length) : rest}`;
}

function withGreeting(body: string, words: string, o: ApplyOptions): string {
	const prefix = o.template === true ? (PREFIX.exec(body)?.[1] ?? "") : "";
	const rest = body.slice(prefix.length);
	if (startsWithGreeting(rest)) return body;
	return (
		prefix + joinAfterGreeting(words, rest, prefix === "" ? o.channel : "sms")
	);
}

function withSignOff(
	body: string,
	signOff: string,
	channel: "sms" | "email",
): string {
	const stop = STOP_LINE.exec(body);
	const main = stop === null ? body : body.slice(0, stop.index);
	if (endsWithClosing(main)) return body;
	const trimmed = main.trimEnd();
	const ended = /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
	const joined =
		channel === "email" ? `${ended}\n\n${signOff}` : `${ended} ${signOff}`;
	if (stop === null) return joined;
	return `${joined}${channel === "email" ? "\n\n" : " "}${stop[2]}`;
}

/** Words of the text that the owner avoids. */
export function avoidedIn(text: string, avoid: readonly string[]): string[] {
	const words = new Set(tokens(text).map((w) => w.toLowerCase()));
	return avoid.filter((a) =>
		a.includes(" ") ? text.toLowerCase().includes(a) : words.has(a),
	);
}

/** The words with the style put on them, or the words as they were when nothing may change. */
export function applyStyle(
	body: string,
	style: StyleParts,
	o: ApplyOptions,
): Styled {
	const steps: { change: Change; run: (t: string) => string }[] = [];
	if (style.formality === "casual")
		steps.push({ change: "contractions", run: contract });
	if (style.formality === "formal")
		steps.push({ change: "full_forms", run: expand });
	if (style.greeting !== null) {
		const words = greetingWords(
			style.greeting,
			o.template === true ? null : o.first_name,
		);
		if (words !== "")
			steps.push({ change: "greeting", run: (t) => withGreeting(t, words, o) });
	}
	if (style.sign_off !== null) {
		const signOff = style.sign_off.trim();
		steps.push({
			change: "sign_off",
			run: (t) => withSignOff(t, signOff, o.channel),
		});
	}
	const fixed = fixedParts(body);
	const limit =
		o.max_chars ??
		(o.channel === "sms" &&
		style.length === "short" &&
		body.length <= SMS_SEGMENT
			? SMS_SEGMENT
			: 4000);
	// Drop the additions, last first, until the words fit (a short writer's text stays one text).
	for (let keep = steps.length; keep >= 0; keep--) {
		let text = body;
		const changes: Change[] = [];
		for (const step of steps.slice(0, keep)) {
			const next = step.run(text);
			if (next !== text) changes.push(step.change);
			text = next;
		}
		if (text.length > limit) continue;
		if (fixedParts(text) !== fixed) continue;
		return { body: text, changes, avoided: avoidedIn(text, style.avoid) };
	}
	return { body, changes: [], avoided: avoidedIn(body, style.avoid) };
}
