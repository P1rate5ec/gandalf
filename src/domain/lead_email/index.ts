import { normalizeEmail, normalizePhone } from "../contact/index.js";
import { MARKETPLACE_SOURCES, type MarketplaceSource } from "../lead/source.js";

/*
 * Lead-notification emails, read by code (lane leadintake, D-187): no model reads them. A
 * marketplace (HomeStars, Angi, Yelp, Thumbtack, Houzz, Google Local Services) or the business's own
 * website form mails the owner "you have a new lead" with the customer's details in the body. The
 * customer is the person named in the body, never the sender.
 *
 * Who sent it is decided from the From address alone: the marketplace's own domains (below) and the
 * senders the owner configured (`lead_intake.senders`). A mail that only looks like a lead
 * notification, from anybody else, is not one: it is left to the ordinary path (the sender is the
 * person). A website form has no built-in sender: only configured ones count.
 *
 * Only labelled values are taken ("Phone: ..."), plus a name in a few fixed subject shapes. A field
 * the mail does not label is unknown (null); nothing is guessed from loose text, so a marketplace's
 * own footer number is never taken for the customer's.
 */

export type LeadEmailSource = MarketplaceSource | "website_form";
export const LEAD_EMAIL_SOURCES: readonly LeadEmailSource[] = [
	...MARKETPLACE_SOURCES,
	"website_form",
];

/** Each marketplace's own sending domains; a subdomain of one counts. */
export const MARKETPLACE_DOMAINS: Readonly<
	Record<MarketplaceSource, readonly string[]>
> = {
	homestars: ["homestars.com"],
	angi: ["angi.com", "angieslist.com", "homeadvisor.com"],
	yelp: ["yelp.com"],
	thumbtack: ["thumbtack.com"],
	houzz: ["houzz.com"],
	// google.com sends many kinds of mail: only the Local Services senders count.
	google_lsa: [],
};

/** Whole addresses that count without configuration. */
export const MARKETPLACE_ADDRESSES: Readonly<
	Record<MarketplaceSource, readonly string[]>
> = {
	homestars: [],
	angi: [],
	yelp: [],
	thumbtack: [],
	houzz: [],
	google_lsa: [
		"local-services-noreply@google.com",
		"localservices-noreply@google.com",
	],
};

/** Extra senders per source: a domain (`example.com`) or a whole address (`forms@example.com`). */
export type LeadSenders = Partial<Record<LeadEmailSource, readonly string[]>>;

export interface LeadEmailInput {
	/** The sender's plain address, lower case (parseFrom). */
	readonly from_address: string;
	readonly subject: string;
	readonly text: string;
}

export interface ParsedLeadEmail {
	readonly source: LeadEmailSource;
	readonly name: string | null;
	/** E.164 when the number could be normalised; otherwise null and `phone_raw` holds it. */
	readonly phone_e164: string | null;
	readonly phone_raw: string | null;
	readonly email: string | null;
	readonly address: string | null;
	readonly postal_code: string | null;
	/** The kind of work, as the notification names it. */
	readonly job: string | null;
	readonly description: string | null;
}

const DOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)+$/;

function matchesSender(address: string, entry: string): boolean {
	const wanted = entry.trim().toLowerCase();
	if (wanted === "") return false;
	if (wanted.includes("@")) return address === wanted;
	if (!DOMAIN.test(wanted)) return false;
	const domain = address.slice(address.lastIndexOf("@") + 1);
	return domain === wanted || domain.endsWith(`.${wanted}`);
}

/** Which source this sender is, or undefined: an ordinary mail from a person. */
export function leadEmailSource(
	from_address: string,
	senders: LeadSenders = {},
): LeadEmailSource | undefined {
	const address = from_address.trim().toLowerCase();
	if (!/^[^@\s]+@[^@\s]+$/.test(address)) return undefined;
	for (const source of LEAD_EMAIL_SOURCES) {
		const builtIn =
			source === "website_form"
				? []
				: [...MARKETPLACE_DOMAINS[source], ...MARKETPLACE_ADDRESSES[source]];
		const entries = [...builtIn, ...(senders[source] ?? [])];
		if (entries.some((entry) => matchesSender(address, entry))) return source;
	}
	return undefined;
}

type Field =
	| "name"
	| "first_name"
	| "last_name"
	| "phone"
	| "email"
	| "address"
	| "city"
	| "postal"
	| "job"
	| "description";

const LABELS: Readonly<Record<Field, readonly string[]>> = {
	name: [
		"name",
		"full name",
		"customer name",
		"customer",
		"client name",
		"client",
		"contact name",
		"contact",
		"homeowner",
		"homeowner name",
		"your name",
	],
	first_name: ["first name"],
	last_name: ["last name", "surname"],
	phone: [
		"phone",
		"phone number",
		"telephone",
		"tel",
		"mobile",
		"mobile number",
		"cell",
		"cell phone",
		"contact number",
		"customer phone",
		"your phone",
	],
	email: [
		"email",
		"e-mail",
		"email address",
		"e-mail address",
		"customer email",
		"your email",
	],
	address: [
		"address",
		"street address",
		"job address",
		"service address",
		"project address",
		"location",
		"job location",
		"project location",
	],
	city: ["city", "town", "city/town"],
	postal: ["postal code", "postal", "postcode", "zip", "zip code"],
	job: [
		"service",
		"service requested",
		"service needed",
		"service type",
		"project",
		"project type",
		"category",
		"job type",
		"job",
		"task",
		"request type",
	],
	description: [
		"message",
		"description",
		"details",
		"comments",
		"comment",
		"notes",
		"project description",
		"project details",
		"job description",
		"job details",
		"request details",
		"customer message",
		"your message",
		"how can we help",
		"how can we help you",
		"what do you need done",
	],
};

const FIELD_OF = new Map<string, Field>(
	(Object.entries(LABELS) as [Field, readonly string[]][]).flatMap(
		([field, labels]) => labels.map((label) => [label, field] as const),
	),
);

const MAX: Readonly<Record<Field, number>> = {
	name: 80,
	first_name: 40,
	last_name: 40,
	phone: 40,
	email: 254,
	address: 160,
	city: 60,
	postal: 16,
	job: 120,
	description: 600,
};

/** One line of plain text: control characters and runs of space become one space. */
const oneLine = (text: string): string =>
	text
		.replace(/\p{Cc}+/gu, " ")
		.replace(/\s+/g, " ")
		.trim();

const labelKey = (label: string): string =>
	oneLine(label)
		.toLowerCase()
		.replace(/[*_]/g, "")
		.replace(/\s*[?:]+$/, "")
		.trim();

/** `Label: value`, or `Label:` alone with the value on the lines below. */
const LABELLED =
	/^\s*[*_>-]*\s*([A-Za-z][A-Za-z /'-]{0,40}?)\s*\**\s*[:：]\s*(.*)$/;

/** A line that ends the labelled part: a signature or a marketplace's footer. */
const FOOTER =
	/^\s*(?:--+|__+|==+|unsubscribe\b|view (?:this )?(?:lead|message|request)\b|reply (?:to|now)\b|respond (?:to|now)\b|this (?:email|message) was sent\b|you(?:'re| are) receiving\b|©|copyright\b)/i;

function labelledValues(text: string): Map<Field, string> {
	const found = new Map<Field, string>();
	let open: Field | undefined;
	const lines = text.split(/\r?\n/);
	for (const raw of lines) {
		if (FOOTER.test(raw)) break;
		const match = LABELLED.exec(raw);
		const field =
			match === null ? undefined : FIELD_OF.get(labelKey(match[1] ?? ""));
		if (field !== undefined && match !== null) {
			open = undefined;
			const value = oneLine(match[2] ?? "");
			// The first labelled value of a kind wins; a later one never replaces it.
			if (found.has(field)) continue;
			if (value === "") {
				open = field;
				continue;
			}
			found.set(field, value);
			if (field === "description") open = field;
			continue;
		}
		if (
			match !== null &&
			FIELD_OF.get(labelKey(match[1] ?? "")) === undefined
		) {
			// Some other label ("Budget: ..."): it ends whatever was open.
			open = undefined;
			continue;
		}
		const line = oneLine(raw);
		// A form's question on its own line ("How can we help?"): the answer is below it.
		const asked = line.endsWith("?") ? FIELD_OF.get(labelKey(line)) : undefined;
		if (asked !== undefined) {
			open = found.has(asked) ? undefined : asked;
			continue;
		}
		if (line === "") {
			// A blank line ends a one-line value; a description may run over paragraphs.
			if (open !== undefined && open !== "description") open = undefined;
			continue;
		}
		if (open === undefined) continue;
		const before = found.get(open);
		found.set(open, before === undefined ? line : `${before} ${line}`);
		if (open !== "description") open = undefined;
	}
	for (const [field, value] of found)
		found.set(field, value.slice(0, MAX[field]).trim());
	return found;
}

/** A name in the fixed subject shapes marketplaces use; nothing else in a subject is read. */
const SUBJECT_NAME: readonly RegExp[] = [
	/^(?:new|you have a new|you've got a new|you received a new)\s+(?:lead|message|request|quote request|inquiry|enquiry|job request|project lead|service request)\s+from\s+(.+?)\s*[.!]?$/i,
	/^(.+?)\s+(?:is requesting a quote|requested a quote|sent you a message|sent you a request|wants a quote|is interested in your services)\b.*$/i,
];

/** Letters, marks, spaces and the few signs a name carries; at most six words. */
const NAME = /^[\p{L}\p{M}][\p{L}\p{M} .'’-]{0,79}$/u;

function cleanName(text: string | undefined): string | null {
	if (text === undefined) return null;
	const name = oneLine(text);
	return NAME.test(name) && name.split(" ").length <= 6 ? name : null;
}

const CA_POSTAL =
	/\b([ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z])[ -]?(\d[ABCEGHJ-NPRSTV-Z]\d)\b/i;
/** A US ZIP only after a state's two letters or at the very end: a street number is not one. */
const US_ZIP = /(?:\b[A-Z]{2}\.?,?\s+|,\s*)(\d{5})(?:-\d{4})?\s*$/;

/** The postal code written in a text, in its usual form ("L4N 2B7", "90210"); null when none. */
export function postalCodeIn(text: string): string | null {
	const ca = CA_POSTAL.exec(text);
	if (ca !== null) return `${ca[1]} ${ca[2]}`.toUpperCase();
	const us = US_ZIP.exec(text.trim());
	if (us !== null) return us[1] ?? null;
	return /^\d{5}$/.test(text.trim()) ? text.trim() : null;
}

/**
 * The lead in a notification mail, or undefined when the sender is not a lead source (the mail is
 * then an ordinary one). Every field the mail does not label is null.
 */
export function parseLeadEmail(
	input: LeadEmailInput,
	options: {
		senders?: LeadSenders;
		default_country?: string | null;
	} = {},
): ParsedLeadEmail | undefined {
	const source = leadEmailSource(input.from_address, options.senders);
	if (source === undefined) return undefined;
	const values = labelledValues(input.text);

	let name = cleanName(values.get("name"));
	if (name === null) {
		const joined = [values.get("first_name"), values.get("last_name")]
			.filter((part): part is string => part !== undefined)
			.join(" ");
		name = joined === "" ? null : cleanName(joined);
	}
	if (name === null) {
		const subject = oneLine(input.subject);
		for (const shape of SUBJECT_NAME) {
			const found = cleanName(shape.exec(subject)?.[1]);
			if (found !== null) {
				name = found;
				break;
			}
		}
	}

	let phone_e164: string | null = null;
	let phone_raw: string | null = null;
	const phone = values.get("phone");
	if (phone !== undefined && /\d/.test(phone)) {
		const normal = normalizePhone(phone, options.default_country ?? null);
		if (normal.ok) phone_e164 = normal.value.e164;
		else if (/^[+\d\s().x#-]{7,40}$/i.test(phone)) phone_raw = phone;
	}

	let email: string | null = null;
	const stated = values.get("email");
	if (stated !== undefined) {
		// "jane@example.com <mailto:jane@example.com>" is how some mail programs write a link.
		const first = /[^\s<>()[\],;]+@[^\s<>()[\],;]+/.exec(stated)?.[0];
		const normal = first === undefined ? undefined : normalizeEmail(first);
		// The customer's address, never the notification's own sender.
		if (
			normal?.ok === true &&
			normal.value !== input.from_address.toLowerCase()
		)
			email = normal.value;
	}

	const street = values.get("address");
	const city = values.get("city");
	const postalLabelled = values.get("postal");
	const address =
		street !== undefined && city !== undefined && !street.includes(city)
			? `${street}, ${city}`.slice(0, MAX.address)
			: (street ?? city ?? null);
	const postal_code =
		(postalLabelled === undefined ? null : postalCodeIn(postalLabelled)) ??
		(address === null ? null : postalCodeIn(address));

	return {
		source,
		name,
		phone_e164,
		phone_raw,
		email,
		address,
		postal_code,
		job: values.get("job") ?? null,
		description: values.get("description") ?? null,
	};
}
