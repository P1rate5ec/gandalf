import { cleanUntrustedText } from "../safety/untrusted_text.js";
import type { LeadKind, TaskKind } from "../shared/enums.js";
import { type Who, whoOf } from "./details.js";
import { digitCount } from "./digits.js";
import { outcomesOf } from "./outcome.js";
import type { CallSort, NoteRecords } from "./records.js";
import {
	type Hidden,
	type NoteFields,
	nothingHidden,
	screenNoteFields,
} from "./screen.js";
import { shownName } from "./strip.js";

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
			/**
			 * The text's lines before the cut and before rule G judges its fields (RD-2): the page's
			 * less the values the caller never agreed to, which are the model's own words (D-113).
			 * What is sent is `sent`.
			 */
			readonly text_lines: readonly string[];
			/** Unused since RD-2 (`sent` is cut and screened already); kept empty. */
			readonly text_stricter: readonly (readonly string[])[];
			/** The text as sent: cut to fit, then its remaining fields screened again (rule G). */
			readonly sent: string;
			/** Rule G hid the caller ID: the call page's "Called from" and the Who card hide it too (R2-2). */
			readonly line_hidden: boolean;
	  };

/** One text message of a few parts. */
export const MAX_NOTE_TEXT = 480;

const MAX_PRODUCTS = 3;
/** The most digits the caller's own words in one note may hold together (D-123). */
const MAX_JOINED_DIGITS = 12;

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
/** In place of a name rule G hides (RD-2). */
const NAME_NOT_SHOWN = "A name was given (not shown).";
/** D-133, RD-N31: holds no digit, so it can never complete a window. Never cut. */
export const SAFETY_LINE =
	"A number was removed for safety; please check the call recording or call back.";
const EXTENSION = / ext \d{1,10}$/;

const mark = (confirmed: boolean): string =>
	confirmed ? "(confirmed on this call)" : "(not confirmed)";

/** The caller's fields a line prints (rule G re-screens those left after the cut). */
type FieldOf = "name" | "products" | "phone" | "line";

/** A line, and whether it is the page's only: it shows a value the caller never agreed to. */
interface Line {
	readonly line: string;
	readonly page_only: boolean;
	readonly fields?: readonly FieldOf[];
	/** The safety line: counted in the 480 characters, never cut. */
	readonly keep?: boolean;
}

const both = (line: string, fields: readonly FieldOf[] = []): Line => ({
	line,
	page_only: false,
	fields,
});

function whoLines(who: Who, nameHidden: boolean): Line[] {
	if (who.name !== null)
		return [
			{
				line: `${who.name.shown} ${mark(who.name.confirmed)}.`,
				page_only: !who.name.confirmed,
				fields: ["name"],
			},
		];
	if (nameHidden) return [both(NAME_NOT_SHOWN)];
	return who.unread ? [both("Details were given. Not confirmed.")] : [];
}

function numberLines(who: Who, safety: boolean): Line[] {
	const lines: Line[] = [];
	if (who.phone !== null)
		lines.push({
			line: `${who.phone.confirmed ? "Call back" : "Number given"} ${who.phone.shown} ${mark(who.phone.confirmed)}.`,
			page_only: !who.phone.confirmed,
			fields: ["phone"],
		});
	else if (who.phone_may_be_card)
		lines.push({
			line: "A number was given and is not shown (it may be a card number).",
			// S-8: a number never agreed to is the page's only, and so is the line in its place.
			page_only: who.phone_hidden_unconfirmed === true,
		});
	else if (who.phone_hidden)
		lines.push(
			both(
				"A number was given and is not shown: card digits were given on this call.",
			),
		);
	// The safety line goes right after the call-back line, or in its place when there is none.
	if (safety)
		lines.splice(lines.length > 0 ? 1 : 0, 0, {
			line: SAFETY_LINE,
			page_only: false,
			keep: true,
		});
	// The carrier's, not the model's: in the text too.
	if (who.phone?.confirmed !== true && who.line !== null)
		lines.push(
			both(`They called from ${who.line} (not proof of who called).`, ["line"]),
		);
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
 * a card. At 13 or more, none of them is shown. Rule G then judges them with the numbers.
 */
function callerWordsOf(records: NoteRecords, found: Who): CallerWords {
	const asked = [...new Set(records.products)];
	const named = asked.slice(0, MAX_PRODUCTS).map(shownName);
	const joined = [found.name?.shown ?? null, ...named].reduce(
		(sum, shown) => sum + (shown === null ? 0 : digitCount(shown)),
		0,
	);
	const hidden = joined > MAX_JOINED_DIGITS;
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

function wantedLines(records: NoteRecords, words: CallerWords): Line[] {
	const named: Readonly<Record<LeadKind, string>> = {
		construction: servicesOf(records).join(", "),
		product: productsOf(words),
		general: "",
	};
	const lines: Line[] = [];
	for (const [kind, words] of INQUIRIES) {
		const there =
			records.lead_kinds.includes(kind) ||
			(kind === "product" && records.products.length > 0);
		if (there)
			lines.push(
				both(
					named[kind] === "" ? `${words}.` : `${words}: ${named[kind]}.`,
					kind === "product" ? ["products"] : [],
				),
			);
	}
	if (lines.length > 0) return lines;
	const asked = ASKED.find(([kind]) => records.task_kinds.includes(kind));
	return [both(asked?.[1] ?? "Left no request.")];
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

/** The caller's fields as printed, in print order, before rule G. */
function fieldsOf(words: CallerWords, found: Who): NoteFields {
	const shown = found.phone?.shown;
	return {
		name: words.who.name?.shown ?? null,
		products: words.products.map((name) =>
			name === PRODUCT_NOT_SHOWN ? null : name,
		),
		phone:
			found.phone === null || shown === undefined
				? null
				: {
						printed: shown,
						base: shown.replace(EXTENSION, ""),
						confirmed: found.phone.confirmed,
					},
		line: found.line,
	};
}

/** What rule G hides, applied to who and the words. */
function applied(
	words: CallerWords,
	fields: NoteFields,
	hidden: Hidden,
): CallerWords {
	const { who } = words;
	const phone = fields.phone;
	const phoneGone = hidden.phone === "none" && who.phone !== null;
	return {
		...words,
		who: {
			...who,
			name: hidden.name ? null : who.name,
			phone:
				who.phone === null || phone === null || hidden.phone === "none"
					? phoneGone
						? null
						: who.phone
					: hidden.phone === "without_extension"
						? { ...who.phone, shown: `${phone.base} (extension not shown)` }
						: who.phone,
			phone_hidden: who.phone_hidden || phoneGone,
			phone_may_be_card: who.phone_may_be_card || phoneGone,
			...(phoneGone && who.phone?.confirmed === false
				? { phone_hidden_unconfirmed: true }
				: {}),
			line: hidden.line ? null : who.line,
			line_hidden: who.line_hidden || (hidden.line && who.line !== null),
		},
		products: words.products.map((name, index) =>
			hidden.products[index] === true ? PRODUCT_NOT_SHOWN : name,
		),
	};
}

interface Built {
	readonly lines: readonly Line[];
	readonly fields: NoteFields;
	readonly hidden: Hidden;
	readonly who: Who;
}

/**
 * The note's lines, with rule G applied (from `start`, for the text after the cut); with
 * `screen` false, `start` is applied as it is.
 */
function linesOf(records: NoteRecords, start?: Hidden, screen = true): Built {
	const { call } = records;
	const found = whoOf(records);
	const raw = callerWordsOf(records, found);
	const fields = fieldsOf(raw, found);
	const from = start ?? nothingHidden(fields);
	const hidden = screen ? screenNoteFields(fields, from) : from;
	const words = applied(raw, fields, hidden);
	const { who } = words;
	const safety =
		hidden.removed ||
		(who.phone_hidden && !who.phone_may_be_card) ||
		records.phone_masked === true;
	const missed =
		(call.sort === "phone" || call.sort === "test_phone") &&
		!records.caller_heard;
	const what = [...(call.urgent ? ["Urgent."] : []), ...outcomesOf(records)];
	const lines: Line[] = [
		...(missed
			? [
					who.line !== null
						? both(`Missed call from ${who.line}.`, ["line"])
						: both(
								who.line_hidden
									? `Missed call from ${NOT_SHOWN}.`
									: "Missed call. No number on record.",
							),
					...(safety
						? [{ line: SAFETY_LINE, page_only: false, keep: true }]
						: []),
					...what.map((line) => both(line)),
				]
			: [
					// G1 or D-123 hid a name that was fit to show on its own.
					...whoLines(who, found.name !== null && who.name === null),
					...wantedLines(records, words),
					...what.map((line) => both(line)),
					...numberLines(who, safety),
				]),
		both(waitingLine(records)),
	];
	return { lines, fields, hidden, who };
}

export function callNoteOf(records: NoteRecords): CallNote {
	const { call } = records;
	if (call.ended_at === null) return { state: "not_ended" };
	if (records.erased) return { state: "not_kept" };
	const sort = SORT_LABELS[call.sort];
	const built = linesOf(records);
	const unscreened = linesOf(records, everythingShown(built), false);
	return {
		state: "note",
		labels: [
			...(call.simulated ? ["Test call"] : []),
			...(call.seeded ? ["Example"] : []),
			...(sort === null ? [] : [sort]),
		],
		lines: built.lines.map(({ line }) => line),
		text_lines: textOf(unscreened.lines).map(({ line }) => line),
		text_stricter: [],
		sent: sentOf(records, built),
		line_hidden: built.who.line_hidden,
	};
}

const textOf = (lines: readonly Line[]): Line[] =>
	lines.filter((line) => !line.page_only);

/** No field hidden, the safety line as screened: `text_lines` before rule G. */
function everythingShown(built: Built): Hidden {
	return { ...nothingHidden(built.fields), removed: built.hidden.removed };
}

/**
 * The text as sent: cut to fit, then rule G on the fields the text still prints (FL-164, RD-N25):
 * a dropped line may bring two fields' digits together. With more hidden, the text is rebuilt and
 * cut again. The page's own screening holds fields the text never prints (a number never agreed
 * to, the caller ID beside a confirmed call-back); its safety line is carried, never cut.
 */
function sentOf(records: NoteRecords, page: Built): string {
	const { fields } = page;
	let hidden: Hidden = {
		...nothingHidden(fields),
		removed: page.hidden.removed,
	};
	for (;;) {
		const built = linesOf(records, hidden, false);
		const kept = cutToFit(textOf(built.lines));
		const present = new Set(kept.flatMap((line) => line.fields ?? []));
		const left: NoteFields = {
			name: present.has("name") ? fields.name : null,
			products: fields.products.map((name) =>
				present.has("products") ? name : null,
			),
			phone: present.has("phone") ? fields.phone : null,
			line: present.has("line") ? fields.line : null,
		};
		const next = screenNoteFields(left, hidden);
		if (sameHidden(next, hidden)) return kept.map(({ line }) => line).join(" ");
		hidden = next;
	}
}

function sameHidden(a: Hidden, b: Hidden): boolean {
	return (
		a.name === b.name &&
		a.phone === b.phone &&
		a.line === b.line &&
		a.removed === b.removed &&
		a.products.every((off, index) => off === b.products[index])
	);
}

/** Whole lines go, the longest first, never the first, the last or the safety line. */
function cutToFit(given: readonly Line[]): Line[] {
	const lines = [...given];
	const length = () => lines.map(({ line }) => line).join(" ").length;
	while (lines.length > 2 && length() > MAX_NOTE_TEXT) {
		const middle = lines
			.slice(1, -1)
			.map((line, index) => ({ line, index: index + 1 }))
			.filter(({ line }) => line.keep !== true);
		if (middle.length === 0) break;
		const longest = Math.max(...middle.map(({ line }) => line.line.length));
		const at = middle.findLast(({ line }) => line.line.length === longest);
		if (at === undefined) break;
		lines.splice(at.index, 1);
	}
	return lines;
}

/** Null when there is no note. The text's lines, cut to fit and screened again (rule G). */
export function noteText(note: CallNote): string | null {
	if (note.state !== "note") return null;
	return note.sent;
}
