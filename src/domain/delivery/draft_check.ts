import { mayBeCardAddress, withoutCardNumbers } from "./card_address.js";

/*
 * What a written message to a customer is checked for before the owner's yes and before it goes
 * by itself (D-179): a link that is not the business's own website or an allowed address, a
 * phone number that is not the business's or the person's own, and words about card details, gift
 * cards, money transfers or payment. Nothing here refuses: it says what was found and why, in
 * the program's own words, and the services decide (a flagged message needs a yes that saw the
 * reasons; one that goes without a yes does not go). Fail closed: what cannot be read as an
 * allowed address or number is flagged.
 */

export const DRAFT_FLAG_CODES = [
	"other_link",
	"other_number",
	"asks_card_details",
	"asks_gift_card",
	"asks_transfer",
	"asks_payment",
] as const;
export type DraftFlagCode = (typeof DRAFT_FLAG_CODES)[number];

export interface DraftFlag {
	readonly code: DraftFlagCode;
	/** Why, for the owner. Never a whole phone number and never a card number. */
	readonly why: string;
}

export interface DraftRules {
	/** Host names that may be linked: the website's and the allowed ones. Their subdomains too. */
	readonly hosts: readonly string[];
	/** The business's numbers and the person's own, in any spelling. */
	readonly numbers: readonly string[];
	/** It goes with an estimate, invoice, change order or purchase request of the office. */
	readonly carries_document: boolean;
	/**
	 * Whole addresses that are not read as links (FL-410): an invoice's pay link exactly as stored
	 * for this message, on its provider's checkout host. Only an address standing alone (spaces or
	 * the ends around it) is read past; anything around or after it is still checked.
	 */
	readonly trusted_links?: readonly string[];
}

/** The worker's and the services' reason for a message that was flagged. */
export const DRAFT_FLAGGED = "draft_flagged";

const MAX_LINKS = 3;

/** Endings a bare name must have to be read as a link (a name after `//` or `www.` needs none). */
const ENDINGS =
	"com|net|org|ca|co|io|ly|me|info|biz|us|uk|app|dev|xyz|top|link|click|shop|site|online|live|gl|to|cc|ru|cn|tk|ws|gg|page|store|tech";
const NAME = "[a-z0-9](?:[a-z0-9-]*[a-z0-9])?";
const LINK = new RegExp(
	[
		// With a scheme: whatever stands where the host does.
		"(?:[a-z][a-z0-9+.-]*:)?//(?:[^\\s/@]*@)?([^\\s/?#:]+)",
		`(?<![\\w@.-])(www\\.(?:${NAME}\\.)+[a-z]{2,})`,
		`(?<![\\w@.-])((?:${NAME}\\.)+(?:${ENDINGS}))(?![\\w-]|\\.[a-z0-9])`,
	].join("|"),
	"gi",
);

const bare = (host: string): string =>
	host
		.toLowerCase()
		.replace(/\.+$/, "")
		.replace(/^www\./, "");

/** A host given as a name, an origin or an address with a path; undefined: not one. */
export function hostOf(address: string): string | undefined {
	const text = address.trim().toLowerCase();
	const host = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^\s/@]*@)?([^\s/?#:]+)/.exec(
		text,
	)?.[1];
	if (host === undefined) return undefined;
	const name = bare(host);
	return /^[a-z0-9.-]+$/.test(name) && name !== "" ? name : undefined;
}

function linkedHosts(text: string): string[] {
	const found: string[] = [];
	for (const match of text.matchAll(LINK)) {
		const host = bare(match[1] ?? match[2] ?? match[3] ?? "");
		if (host !== "" && !found.includes(host)) found.push(host);
	}
	return found;
}

const isOwnHost = (host: string, own: readonly string[]): boolean =>
	own.some((one) => host === one || host.endsWith(`.${one}`));

/* A number as people write one here (with or without a 1), or any number written with a plus. */
const PHONE =
	/(?<![\w.+-])(?:\+\d[\d\s().-]{6,20}\d|(?:1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4})(?![\d-])/g;

const digitsOf = (text: string): string => text.replace(/\D/g, "");
/** Compared by the last ten digits: +1 416 555 0100 and (416) 555-0100 are one number. */
const tail = (digits: string): string => digits.slice(-10);

function otherNumbers(text: string, own: readonly string[]): string[] {
	const mine = new Set(
		own.map((one) => tail(digitsOf(one))).filter((d) => d.length >= 7),
	);
	const found: string[] = [];
	for (const match of text.matchAll(PHONE)) {
		const digits = digitsOf(match[0]);
		if (digits.length < 8 || digits.length > 15) continue;
		if (!mine.has(tail(digits)) && !found.includes(digits)) found.push(digits);
	}
	return found;
}

/*
 * The program's own warning ("Please never send a card number by message.") asks for nothing; it
 * is read past. Only a plain "never / do not send ... a card number" is: anything else is checked.
 */
const CARD_WARNING =
	/\b(?:never|do\s+not|don'?t)\s+(?:send|share|give|text|email)\s+(?:us\s+)?(?:a\s+|your\s+|any\s+)?card\s+numbers?(?:\s+by\s+(?:message|text|e-?mail))?/gi;

const CARD_DETAILS =
	/\b(?:card\s+(?:numbers?|details|info(?:rmation)?)|(?:credit|debit|bank)\s+cards?|cvv|cvc|security\s+code|expiry(?:\s+date)?|expiration\s+date|card\s+on\s+file)\b/i;
const GIFT_CARD =
	/\b(?:gift\s*cards?|gift\s+certificates?|vouchers?|prepaid\s+cards?|(?:itunes|google\s+play|steam|amazon|apple)\s+cards?)\b/i;
const TRANSFER =
	/\b(?:wire(?:d|\s+transfers?|\s+(?:the\s+|your\s+|a\s+)?(?:money|funds|deposit|payment|balance)|\s+(?:it|us|me))|western\s+union|money\s*gram|money\s+orders?|bank\s+transfers?|bitcoins?|btc|crypto(?:currency|currencies)?|usdt|ethereum|zelle|cash\s*app|venmo|paypal)\b/i;
const PAYMENT =
	/\b(?:pay|pays|paying|payments?|prepay|deposits?|e-?transfers?|interac|(?:amount|balance)\s+(?:due|owing|owed)|send\s+(?:us\s+|me\s+)?(?:the\s+)?(?:money|funds))\b/i;

/** The last digits of a number, or nothing where even those may be part of a card number. */
const ending = (digits: string): string =>
	mayBeCardAddress(digits) ? "" : ` (ending ${digits.slice(-4)})`;

const escaped = (text: string): string =>
	text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The words with each trusted address that stands alone taken out. */
function withoutTrusted(text: string, trusted: readonly string[]): string {
	let rest = text;
	for (const one of trusted) {
		const link = one.normalize("NFKC");
		if (!/^https:\/\/\S+$/.test(link)) continue;
		rest = rest.replace(
			new RegExp(`(?<=^|\\s)${escaped(link)}(?=\\s|$)`, "g"),
			" ",
		);
	}
	return rest;
}

/** Everything found in the words; none: nothing was. */
export function checkDraft(body: string, rules: DraftRules): DraftFlag[] {
	const text = body.normalize("NFKC");
	const flags: DraftFlag[] = [];
	const own = rules.hosts.flatMap((one) => hostOf(one) ?? []);
	// A trusted address is the provider's, not the message's own words: links and numbers read past it.
	const words = withoutTrusted(text, rules.trusted_links ?? []);
	for (const host of linkedHosts(words)
		.filter((one) => !isOwnHost(one, own))
		.slice(0, MAX_LINKS))
		flags.push({
			code: "other_link",
			why: `It has a link to ${withoutCardNumbers(host).slice(0, 80)}, which is not your website or an allowed address.`,
		});
	const [number] = otherNumbers(words, rules.numbers);
	if (number !== undefined)
		flags.push({
			code: "other_number",
			why: `It has a phone number that is not yours and not this person's${ending(number)}.`,
		});
	if (CARD_DETAILS.test(text.replace(CARD_WARNING, " ")))
		flags.push({
			code: "asks_card_details",
			why: "It speaks of card details. A card number is never asked for in a message.",
		});
	if (GIFT_CARD.test(text))
		flags.push({
			code: "asks_gift_card",
			why: "It speaks of gift cards or vouchers.",
		});
	if (TRANSFER.test(text))
		flags.push({
			code: "asks_transfer",
			why: "It speaks of a wire transfer, a money transfer service or a digital currency.",
		});
	if (!rules.carries_document && PAYMENT.test(text))
		flags.push({
			code: "asks_payment",
			why: "It asks for payment and goes with no estimate or invoice.",
		});
	return flags;
}

/** The codes, in the order found, as one word: what a yes says it saw. */
export const flagsSeen = (
	flags: readonly { readonly code: string }[],
): string =>
	flags.length === 0 ? "none" : flags.map((flag) => flag.code).join(",");
