import { cleanUntrustedText } from "../safety/untrusted_text.js";
import type { LeadKind, TaskKind } from "../shared/enums.js";
import { type Who, whoOf } from "./details.js";
import { outcomesOf } from "./outcome.js";
import type { CallSort, NoteRecords } from "./records.js";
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
			readonly lines: readonly string[];
	  };

/** One text message of a few parts. */
export const MAX_NOTE_TEXT = 480;

const MAX_PRODUCTS = 3;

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

const mark = (confirmed: boolean): string =>
	confirmed ? "(confirmed on this call)" : "(not confirmed)";

function whoLines(who: Who): string[] {
	if (who.name !== null)
		return [`${who.name.shown} ${mark(who.name.confirmed)}.`];
	return who.unread ? ["Details were given. Not confirmed."] : [];
}

function numberLines(who: Who): string[] {
	const lines: string[] = [];
	if (who.phone !== null)
		lines.push(
			`${who.phone.confirmed ? "Call back" : "Number given"} ${who.phone.shown} ${mark(who.phone.confirmed)}.`,
		);
	else if (who.phone_hidden)
		lines.push(
			"A number was given and is not shown: card digits were given on this call.",
		);
	if (who.phone?.confirmed !== true && who.line !== null)
		lines.push(`They called from ${who.line} (not proof of who called).`);
	return lines.length === 0 ? ["No number on record."] : lines;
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

function productsOf(records: NoteRecords): string {
	const asked = new Set(records.products);
	const names = [...asked]
		.map(shownName)
		.filter((name) => name !== null)
		.slice(0, MAX_PRODUCTS);
	const more = asked.size - names.length;
	return names.length === 0
		? ""
		: `${names.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

function wantedLines(records: NoteRecords): string[] {
	const named: Readonly<Record<LeadKind, string>> = {
		construction: servicesOf(records).join(", "),
		product: productsOf(records),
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

function linesOf(records: NoteRecords): string[] {
	const { call } = records;
	const who = whoOf(records);
	const missed =
		(call.sort === "phone" || call.sort === "test_phone") &&
		!records.caller_heard;
	const what = [...(call.urgent ? ["Urgent."] : []), ...outcomesOf(records)];
	return [
		...(missed
			? [
					who.line === null
						? "Missed call. No number on record."
						: `Missed call from ${who.line}.`,
					...what,
				]
			: [
					...whoLines(who),
					...wantedLines(records),
					...what,
					...numberLines(who),
				]),
		waitingLine(records),
	];
}

export function callNoteOf(records: NoteRecords): CallNote {
	const { call } = records;
	if (call.ended_at === null) return { state: "not_ended" };
	if (records.erased) return { state: "not_kept" };
	const sort = SORT_LABELS[call.sort];
	return {
		state: "note",
		labels: [
			...(call.simulated ? ["Test call"] : []),
			...(call.seeded ? ["Example"] : []),
			...(sort === null ? [] : [sort]),
		],
		lines: linesOf(records),
	};
}

/** Null when there is no note. Whole lines go, the longest first, never the first or the last. */
export function noteText(note: CallNote): string | null {
	if (note.state !== "note") return null;
	const lines = [...note.lines];
	while (lines.length > 2 && lines.join(" ").length > MAX_NOTE_TEXT) {
		const middle = lines.slice(1, -1);
		const longest = Math.max(...middle.map((line) => line.length));
		lines.splice(1 + middle.findLastIndex((l) => l.length === longest), 1);
	}
	return lines.join(" ");
}
