import { formatMoneyForSpeech } from "../pricing/index.js";
import { extractMoneyAndPercentClaims } from "../safety/index.js";

/**
 * Listing text from the confirmed record, and the check that a text says nothing else. The
 * check is closed: a number, a size, a price or a word that the record does not hold is a
 * problem unless it is one of the few neutral words below. It errs towards refusing.
 */

export interface ListingFacts {
	readonly title: string;
	readonly category: string | null;
	readonly condition: string | null;
	readonly measurements: string | null;
	readonly price_minor: number | null;
	readonly currency: string | null;
	/** What is for sale now. */
	readonly quantity: number;
}

export interface ListingText {
	readonly title: string;
	readonly body: string;
}

export interface ChannelRules {
	readonly title_max: number;
	readonly body_max: number;
}

export type ListingProblem =
	| "title_empty"
	| "body_empty"
	| "title_too_long"
	| "body_too_long"
	| "price_not_in_record"
	| "number_not_in_record"
	| "size_not_in_record"
	| "claim_not_in_record"
	| "contact_or_link";

export function composeListing(f: ListingFacts): ListingText {
	const lines = [f.title];
	if (f.condition !== null) lines.push(`Condition: ${f.condition}`);
	if (f.measurements !== null) lines.push(`Size: ${f.measurements}`);
	if (f.quantity > 1) lines.push(`Quantity: ${f.quantity}`);
	const price = priceText(f);
	if (price !== null)
		lines.push(`Price: ${price}${f.quantity > 1 ? " each" : ""}`);
	return { title: f.title, body: lines.join("\n") };
}

/** Always with the code: a dollar sign alone does not say whose dollar. */
function priceText(f: ListingFacts): string | null {
	if (f.price_minor === null || f.currency === null) return null;
	const money = formatMoneyForSpeech(f.price_minor, f.currency);
	return money.endsWith(f.currency) ? money : `${money} ${f.currency}`;
}

/** Words that claim nothing about the thing. A fact's own words are allowed beside these. */
const NEUTRAL = new Set(
	"a an and are at by condition details each for has have in is it item of on our per price quantity sale size the there these this to we with".split(
		" ",
	),
);
/** Turns the next word round: allowed only as the record itself says it. */
const NEGATIONS = new Set(
	"no not none never without non nothing neither nor isn't aren't doesn't free zero except".split(
		" ",
	),
);
const UNITS =
	/^(?:mm|cm|m|km|in|inch|inches|ft|foot|feet|yd|yard|yards|g|kg|lb|lbs|oz|l|ml|gal|gallons?|litres?|liters?|metres?|meters?|w|kw|v|volts?|watts?|amps?|hp|ghz|gb|tb|years?|months?|weeks?|days?|hours?|"|')$/;

const TOKEN = /\p{Sc}|\p{N}+(?:[.,]\p{N}+)*|\p{L}+(?:['’]\p{L}+)*|["']/gu;
const isNumber = (token: string): boolean => /^\p{N}/u.test(token);

function tokens(text: string): string[] {
	return [...text.normalize("NFKC").toLowerCase().matchAll(TOKEN)].map((m) =>
		m[0].replace(/’/g, "'"),
	);
}

/** The text as separate statements, so no two facts run together. */
function statements(text: string): string[][] {
	return text
		.normalize("NFKC")
		.split(/[\n;()[\]!?]+|[.,](?!\p{N})|\s[-–—]\s/u)
		.map(tokens)
		.filter((list) => list.length > 0);
}

function plain(number: string): string {
	const digits = number.replace(/,(?=\d{3}(?:\D|$))/g, "");
	return /^\d+(?:\.\d+)?$/.test(digits) ? String(Number(digits)) : digits;
}

/** Whether `run` stands in one of the record's statements, word for word and in order. */
function inRecord(
	run: readonly string[],
	record: readonly string[][],
): boolean {
	return record.some((s) =>
		s.some((_w, at) => run.every((word, i) => s[at + i] === word)),
	);
}

const CONTACT =
	/@|https?:|www\.|\b[a-z0-9-]+\.(?:com|ca|net|org|io|test|co)\b|(?:\d[\s().-]*){7,}/i;

export function checkListingText(
	text: ListingText,
	f: ListingFacts,
	rules: ChannelRules,
): ListingProblem[] {
	const problems = new Set<ListingProblem>();
	if (text.title.trim() === "") problems.add("title_empty");
	if (text.body.trim() === "") problems.add("body_empty");
	if (text.title.length > rules.title_max) problems.add("title_too_long");
	if (text.body.length > rules.body_max) problems.add("body_too_long");
	const facts = [f.title, f.category, f.condition, f.measurements].filter(
		(t): t is string => t !== null,
	);
	for (const part of [text.title, text.body]) {
		if (CONTACT.test(part.normalize("NFKC"))) problems.add("contact_or_link");
		checkPrice(part, f, problems);
		checkWords(part, f, facts, problems);
	}
	return [...problems];
}

function checkPrice(
	text: string,
	f: ListingFacts,
	problems: Set<ListingProblem>,
): void {
	for (const claim of extractMoneyAndPercentClaims(text))
		if (
			claim.kind !== "money" ||
			f.price_minor === null ||
			claim.amount_cents !== f.price_minor
		)
			problems.add("price_not_in_record");
	/* The only currency marks are this currency's. */
	const marks = text.normalize("NFKC").match(/\p{Sc}|\b[A-Z]{3}\b/gu) ?? [];
	const codes = new Set(["USD", "CAD", "EUR", "GBP", "AUD", "MXN", "INR"]);
	for (const mark of marks) {
		const dollar = f.currency === "CAD" || f.currency === "USD";
		const other = /\p{Sc}/u.test(mark)
			? !(mark === "$" && dollar)
			: codes.has(mark) && mark !== f.currency;
		if (other) problems.add("price_not_in_record");
	}
}

function checkWords(
	text: string,
	f: ListingFacts,
	facts: readonly string[],
	problems: Set<ListingProblem>,
): void {
	const record = facts.flatMap(statements);
	const sizes = new Set<string>();
	for (const s of record)
		s.forEach((token, i) => {
			if (!isNumber(token)) return;
			sizes.add(`${plain(token)} ${s[i + 1] ?? ""}`);
		});
	const price =
		f.price_minor === null
			? undefined
			: plain((f.price_minor / 100).toFixed(2));
	const code = (f.currency ?? "").toLowerCase();

	for (const list of statements(text)) {
		let run: string[] = [];
		const flush = () => {
			if (run.length > 0 && !inRecord(run, record))
				problems.add("claim_not_in_record");
			run = [];
		};
		list.forEach((token, i) => {
			const next = list[i + 1] ?? "";
			const before = list[i - 1] ?? "";
			if (isNumber(token)) {
				flush();
				const n = plain(token);
				if (UNITS.test(next)) {
					if (!sizes.has(`${n} ${next}`)) problems.add("size_not_in_record");
					return;
				}
				const isPrice =
					n === price &&
					(/\p{Sc}/u.test(before) || next === code || before === "price");
				const isCount = n === String(f.quantity) && before === "quantity";
				/* A number of the record stands only beside a word it stands beside there. */
				const isFact =
					(next !== "" && inRecord([token, next], record)) ||
					(before !== "" && inRecord([before, token], record)) ||
					(list.length === 1 && inRecord([token], record));
				if (!isPrice && !isCount && !isFact)
					problems.add("number_not_in_record");
				return;
			}
			if (token === code || token === "dollars" || /\p{Sc}/u.test(token)) {
				flush();
				return;
			}
			if (NEGATIONS.has(token)) {
				flush();
				if (!inRecord([token, next], record) || next === "")
					problems.add("claim_not_in_record");
				run = [token];
				return;
			}
			if (NEUTRAL.has(token) && !inRecord([...run, token], record)) {
				flush();
				return;
			}
			if (NEUTRAL.has(token) && run.length === 0) return;
			run.push(token);
		});
		flush();
	}
}
