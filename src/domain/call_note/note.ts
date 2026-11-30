import { cleanUntrustedText } from "../safety/untrusted_text.js";
import type { LeadKind, TaskKind } from "../shared/enums.js";
import { type Who, whoOf, withoutNumbers } from "./details.js";
import { digitCount } from "./digits.js";
import { outcomesOf } from "./outcome.js";
import type { CallSort, NoteRecords } from "./records.js";
import { mayBeCard, shownName } from "./strip.js";

/*
 * The note of one call: fixed words and what is on record, and nothing else. The lines, in order:
 * who, what they wanted, urgent, what came of it, the number, what waits for the owner.
 */

export type CallNote =
	| { readonly state: "not_ended" }
	| { readonly state: "not_kept" }
	| {
			readonly state: "note";
			readonly labels: readonly string[];
			/** The page's: every line, a value the caller never agreed to marked "(not confirmed)". */
			readonly lines: readonly string[];
			/** The text's: the lines less those values, which are the model's own words (D-113). */
			readonly text_lines: readonly string[];
			/**
			 * The text's lines at each stricter step than `text_lines` (the caller's words gone, then
			 * the numbers too), in order: for a cut that brings two lines' digits together into a card.
			 */
			readonly text_stricter: readonly (readonly string[])[];
	  };

/** One text message of a few parts. */
export const MAX_NOTE_TEXT = 480;

const MAX_PRODUCTS = 3;
/** The most digits the caller's own words in one note may hold together (D-123). */
const MAX_JOINED_DIGITS = 12;

/**
 * How much of the caller's a note shows, from the most to the least (D-124 C-1): all that passes
 * its own check; none of the caller's own words; and no number either.
 */
const STRICTNESS = ["as_is", "no_words", "no_numbers"] as const;
type Strictness = (typeof STRICTNESS)[number];

const SORT_LABELS: Readonly<Record<CallSort, string | null>> = {
	phone: null,
	test_phone: "Test phone",
	web_form: "Website form",
	web_chat: "Web chat",
	text: "Text conversation",
};

const INQUIRIES: readonly (readonly [LeadKind, string])[] = [
	["construction", "Construction inquiry"],
	["product", "Product inquiry"],
	["general", "General inquiry"],
];

/** What a caller asked for, when there is no inquiry on record; the first that is there. */
const ASKED: readonly (readonly [TaskKind, string])[] = [
	["urgent", "Reported something urgent."],
	["estimate_request", "Asked for an estimate."],
	["callback", "Asked for a call back."],
	["product_inquiry", "Asked about a product."],
	["offer_review", "Made an offer."],
	["follow_up", "Needs a follow-up."],
];

/** What an open task asks of the owner, in the order it is said. */
const TO_DO: readonly (readonly [TaskKind, string])[] = [
	["urgent", "the urgent task"],
	["callback", "call back"],
	["estimate_request", "the estimate"],
	["product_inquiry", "the product question"],
	["offer_review", "the offer"],
	["follow_up", "follow up"],
	["appointment_change_notice", "the changed visit"],
	["review_unverified", "check the details"],
	["message_approval", "a message to approve"],
];

/** In place of a number whose digits may be a card's (D-116). */
const NOT_SHOWN = "a number not shown (it may be a card number)";
/** In place of a product's name that is not fit to show, digits enough to be a number among them (D-116). */
const PRODUCT_NOT_SHOWN = "a product (name not shown)";

const mark = (confirmed: boolean): string =>
	confirmed ? "(confirmed on this call)" : "(not confirmed)";

/** A line, and whether it is the page's only: it shows a value the caller never agreed to. */
interface Line {
	readonly line: string;
	readonly page_only: boolean;
}

const both = (line: string): Line => ({ line, page_only: false });

function whoLines(who: Who): Line[] {
	if (who.name !== null)
		return [
			{
				line: `${who.name.shown} ${mark(who.name.confirmed)}.`,
				page_only: !who.name.confirmed,
			},
		];
	return who.unread ? [both("Details were given. Not confirmed.")] : [];
}

function numberLines(who: Who): Line[] {
	const lines: Line[] = [];
	if (who.phone !== null)
		lines.push({
			line: `${who.phone.confirmed ? "Call back" : "Number given"} ${who.phone.shown} ${mark(who.phone.confirmed)}.`,
			page_only: !who.phone.confirmed,
		});
	else if (who.phone_may_be_card)
		lines.push(
			both("A number was given and is not shown (it may be a card number)."),
		);
	else if (who.phone_hidden)
		lines.push(
			both(
				"A number was given and is not shown: card digits were given on this call.",
			),
		);
	// The carrier's, not the model's: in the text too.
	if (who.phone?.confirmed !== true && who.line !== null)
		lines.push(both(`They called from ${who.line} (not proof of who called).`));
	else if (who.phone?.confirmed !== true && who.line_hidden)
		lines.push(
			both(`They called from ${NOT_SHOWN} (not proof of who called).`),
		);
	return lines.length === 0 ? [both("No number on record.")] : lines;
}

/** A stored job type is a model's words: only one that is exactly one configured service counts. */
function servicesOf({ job_types, services }: NoteRecords): string[] {
	const found = new Set<string>();
	for (const stored of job_types) {
		const [only, ...others] = services.filter((name) => name === stored);
		if (only !== undefined && others.length === 0)
			found.add(cleanUntrustedText(only));
	}
	return [...found];
}

/** The caller's own words one note shows: the name and the products' names. */
interface CallerWords {
	readonly who: Who;
	/** As shown, in order: a name not fit to show says a product was asked about, so the lead is not lost. */
	readonly products: readonly string[];
	/** Products asked about beyond those shown. */
	readonly more: number;
}

/**
 * Each field is held to its own limit (strip.ts), and their digits are then counted together
 * (D-123): four a field is under each field's limit, but a name and three products make sixteen,
 * a card. At 13 or more, none of them is shown. Numbers keep their own card check (details.ts).
 */
function callerWordsOf(
	records: NoteRecords,
	found: Who,
	strictness: Strictness,
): CallerWords {
	const asked = [...new Set(records.products)];
	const named = asked.slice(0, MAX_PRODUCTS).map(shownName);
	const joined = [found.name?.shown ?? null, ...named].reduce(
		(sum, shown) => sum + (shown === null ? 0 : digitCount(shown)),
		0,
	);
	const hidden = strictness !== "as_is" || joined > MAX_JOINED_DIGITS;
	return {
		who: hidden ? { ...found, name: null } : found,
		products: named.map((name) =>
			hidden || name === null ? PRODUCT_NOT_SHOWN : name,
		),
		more: asked.length - named.length,
	};
}

function productsOf({ products, more }: CallerWords): string {
	return products.length === 0
		? ""
		: `${products.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

function wantedLines(records: NoteRecords, words: CallerWords): string[] {
	const named: Readonly<Record<LeadKind, string>> = {
		construction: servicesOf(records).join(", "),
		product: productsOf(words),
		general: "",
	};
	const lines: string[] = [];
	for (const [kind, words] of INQUIRIES) {
		const there =
			records.lead_kinds.includes(kind) ||
			(kind === "product" && records.products.length > 0);
		if (there)
			lines.push(
				named[kind] === "" ? `${words}.` : `${words}: ${named[kind]}.`,
			);
	}
	if (lines.length > 0) return lines;
	const asked = ASKED.find(([kind]) => records.task_kinds.includes(kind));
	return [asked?.[1] ?? "Left no request."];
}

const counted = (n: number, one: string, many: string): string[] =>
	n > 0 ? [n === 1 ? `1 ${one}` : `${n} ${many}`] : [];

function waitingLine({ waiting }: NoteRecords): string {
	const { open_tasks, alert, messages, product_requests } = waiting;
	const known = TO_DO.map(([kind]) => kind);
	const parts = [
		// The alert's own task says it, while that is open.
		...(alert && !open_tasks.includes("urgent") ? ["the urgent alert"] : []),
		...TO_DO.filter(
			([kind]) =>
				open_tasks.includes(kind) &&
				// The messages themselves are counted below.
				(kind !== "message_approval" || messages === 0),
		).map(([, words]) => words),
		...(open_tasks.some((kind) => !known.includes(kind))
			? ["another task"]
			: []),
		...counted(messages, "message to approve", "messages to approve"),
		...counted(product_requests, "product request", "product requests"),
	];
	return parts.length === 0
		? "Nothing for you to do."
		: `For you: ${parts.join(", ")}.`;
}

function linesOf(records: NoteRecords, strictness: Strictness): Line[] {
	const { call } = records;
	const found = whoOf(records);
	const words = callerWordsOf(
		records,
		strictness === "no_numbers" ? withoutNumbers(found) : found,
		strictness,
	);
	const { who } = words;
	const missed =
		(call.sort === "phone" || call.sort === "test_phone") &&
		!records.caller_heard;
	const what = [...(call.urgent ? ["Urgent."] : []), ...outcomesOf(records)];
	return [
		...(missed
			? [
					both(
						who.line !== null
							? `Missed call from ${who.line}.`
							: who.line_hidden
								? `Missed call from ${NOT_SHOWN}.`
								: "Missed call. No number on record.",
					),
					...what.map(both),
				]
			: [
					...whoLines(who),
					...wantedLines(records, words).map(both),
					...what.map(both),
					...numberLines(who),
				]),
		both(waitingLine(records)),
	];
}

export function callNoteOf(records: NoteRecords): CallNote {
	const { call } = records;
	if (call.ended_at === null) return { state: "not_ended" };
	if (records.erased) return { state: "not_kept" };
	const sort = SORT_LABELS[call.sort];
	const steps = STRICTNESS.map((strictness) => linesOf(records, strictness));
	const page = holdingNoCard(steps.map((all) => all.map(({ line }) => line)));
	const text = holdingNoCard(
		steps.map((all) => all.filter((l) => !l.page_only).map(({ line }) => line)),
	);
	return {
		state: "note",
		labels: [
			...(call.simulated ? ["Test call"] : []),
			...(call.seeded ? ["Example"] : []),
			...(sort === null ? [] : [sort]),
		],
		lines: page.lines,
		text_lines: text.lines,
		text_stricter: text.stricter,
	};
}

/**
 * The lines, checked as a whole (D-124 C-1): each field and number passes its own check, but their
 * digits can still add up to a card across the lines. Then the caller's own words go; if the whole
 * may still be a card, the numbers go too. The page and the text are judged each on its own, so
 * the text keeps what only the page's lines make a card of. `steps` are the lines at each
 * strictness, from the least; `stricter` are those after the one taken.
 */
function holdingNoCard(steps: readonly string[][]): {
	lines: string[];
	stricter: string[][];
} {
	const found = steps.findIndex((lines) => !mayBeCard(lines.join(" ")));
	// None passes: nothing of the caller's is left to hide; what is left is the note's own words.
	const at = found === -1 ? steps.length - 1 : found;
	return { lines: steps[at] ?? [], stricter: steps.slice(at + 1) };
}

/** Whole lines go, the longest first, never the first or the last. */
function cutToFit(given: readonly string[]): string {
	const lines = [...given];
	while (lines.length > 2 && lines.join(" ").length > MAX_NOTE_TEXT) {
		const middle = lines.slice(1, -1);
		const longest = Math.max(...middle.map((line) => line.length));
		lines.splice(1 + middle.findLastIndex((l) => l.length === longest), 1);
	}
	return lines.join(" ");
}

/**
 * Null when there is no note. Only the text's lines, cut to fit. A line cut out of the middle
 * brings the digits either side of it together, so the text that is sent is checked again: when it
 * may be a card, the next stricter step is cut and checked in its place (the caller's words go
 * first, then the numbers).
 */
export function noteText(note: CallNote): string | null {
	if (note.state !== "note") return null;
	let text = "";
	for (const lines of [note.text_lines, ...note.text_stricter]) {
		text = cutToFit(lines);
		if (!mayBeCard(text)) return text;
	}
	// None passes: the strictest, which holds nothing of the caller's to hide.
	return text;
}
