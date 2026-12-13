import { parsePhoneNumberFromString } from "libphonenumber-js";
import { hoursFromSchema, parseHoursText } from "./hours_text.js";
import { type Block, type PageWords, squash } from "./html.js";

/*
 * Candidate business facts from the pages of the owner's website (D-164). Pure and deterministic:
 * each candidate carries the page it came from and the words on that page it was read from, and
 * its value is made from those words by the same reading every time. A model may only point at
 * words (`fromQuote`): what it says is used only when the words are really on the page and the
 * same reading makes a value of them. Nothing here is a fact until the owner accepts it; a fact
 * the pages do not state is not proposed, so it stays unknown.
 */

/** The business file paths an import may propose, in the order they are shown. */
export const IMPORT_PATHS = [
	"business.name",
	"locale.default_country",
	"website.contact.phone_e164",
	"website.contact.email",
	"website.contact.address",
	"hours.weekly",
	"topics.hours",
	"topics.services",
	"topics.service_area",
	"topics.emergency_policy",
	"topics.estimate_process",
	"topics.payment_methods",
	"topics.delivery",
	"topics.returns",
	"topics.warranty",
] as const;
export type ImportPath = (typeof IMPORT_PATHS)[number];
export const isImportPath = (path: string): path is ImportPath =>
	(IMPORT_PATHS as readonly string[]).includes(path);

/** What each path is called on the owner's screens. */
export const IMPORT_TITLES: Readonly<Record<ImportPath, string>> = {
	"business.name": "Business name",
	"locale.default_country": "Country",
	"website.contact.phone_e164": "Public phone number",
	"website.contact.email": "Public email",
	"website.contact.address": "Address",
	"hours.weekly": "Opening hours (for open or closed)",
	"topics.hours": "Hours, as said to callers",
	"topics.services": "Services",
	"topics.service_area": "Service area",
	"topics.emergency_policy": "Emergencies",
	"topics.estimate_process": "Estimates",
	"topics.payment_methods": "Payment",
	"topics.delivery": "Delivery and pickup",
	"topics.returns": "Returns and refunds",
	"topics.warranty": "Warranty",
};

/** How a candidate was found: the page's structured data, its words, or a model's pointer to words. */
export type Found = "data" | "words" | "model";

export interface Candidate {
	readonly path: ImportPath;
	readonly value: unknown;
	/** The words on the page (or in its structured data) the value was read from. */
	readonly quote: string;
	readonly url: string;
	readonly found: Found;
}

export interface ReadPage {
	readonly url: string;
	readonly words: PageWords;
}

export interface ExtractContext {
	/** YYYY-MM-DD, for a topic's approved_on. */
	readonly today: string;
	/** The business file's country, used to read a number written without +. */
	readonly country?: string | undefined;
}

export const MAX_QUOTE = 600;
const MIN_TOPIC = 20;
const APPROVED_BY = "owner, from the website";

const topicValue = (answer: string, ctx: ExtractContext) => ({
	answer,
	approved_by: APPROVED_BY,
	approved_on: ctx.today,
});

const COUNTRY_NAMES: Readonly<Record<string, string>> = {
	canada: "CA",
	"united states": "US",
	"united states of america": "US",
	usa: "US",
	"united kingdom": "GB",
	uk: "GB",
	ireland: "IE",
	australia: "AU",
	"new zealand": "NZ",
};

export function countryOf(value: unknown): string | undefined {
	const text =
		typeof value === "string"
			? value
			: value !== null && typeof value === "object"
				? (value as Record<string, unknown>).name
				: undefined;
	if (typeof text !== "string") return undefined;
	const t = text.trim();
	if (/^[A-Za-z]{2}$/.test(t)) return t.toUpperCase();
	return COUNTRY_NAMES[t.toLowerCase()];
}

const PHONE_SHAPE = /(?:\+|\b)\(?\d[\d\s().-]{6,20}\d\b/g;

/** The first number in the words that reads as a real phone number, in E.164. */
export function phoneIn(words: string, country?: string): string | undefined {
	for (const m of words.matchAll(PHONE_SHAPE)) {
		const raw = m[0].trim();
		const digits = raw.replace(/\D/g, "");
		if (digits.length < 7 || digits.length > 15) continue;
		const parsed = parsePhoneNumberFromString(
			raw,
			(country ?? undefined) as Parameters<
				typeof parsePhoneNumberFromString
			>[1],
		);
		if (parsed?.isValid()) return parsed.number;
	}
	return undefined;
}

const EMAIL =
	/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})+/;
export function emailIn(words: string): string | undefined {
	const m = EMAIL.exec(words);
	if (m === null) return undefined;
	const email = m[0].replace(/\.$/, "");
	return email.length <= 254 ? email.toLowerCase() : undefined;
}

/** A value for a path from words a model pointed at: the same reading as for words found here. */
export function fromQuote(
	path: ImportPath,
	quote: string,
	ctx: ExtractContext,
): unknown | undefined {
	const q = squash(quote);
	if (q === "" || q.length > MAX_QUOTE) return undefined;
	switch (path) {
		case "business.name":
			return q.length >= 2 && q.length <= 80 && !/https?:|@/.test(q)
				? q
				: undefined;
		case "locale.default_country":
			return undefined; // only from structured data
		case "website.contact.phone_e164":
			return phoneIn(q, ctx.country);
		case "website.contact.email":
			return emailIn(q);
		case "website.contact.address":
			return q.length >= 8 && q.length <= 200 && /\d/.test(q) ? q : undefined;
		case "hours.weekly":
			return parseHoursText(q);
		default:
			return q.length >= MIN_TOPIC ? topicValue(q, ctx) : undefined;
	}
}

// --- structured data (JSON-LD) ------------------------------------------------------------

const BUSINESS_TYPE =
	/business|contractor|organization|store|plumber|electrician|roofing|locksmith|movingcompany|housepainter|hvac|professionalservice|homeandconstruction/i;

/** Every object in the JSON-LD, @graph and nesting included, to a fixed depth and count. */
function nodes(data: unknown): Record<string, unknown>[] {
	const out: Record<string, unknown>[] = [];
	const walk = (value: unknown, depth: number) => {
		if (depth > 6 || out.length > 200) return;
		if (Array.isArray(value)) {
			for (const v of value.slice(0, 100)) walk(v, depth + 1);
			return;
		}
		if (value === null || typeof value !== "object") return;
		const node = value as Record<string, unknown>;
		out.push(node);
		for (const v of Object.values(node)) walk(v, depth + 1);
	};
	walk(data, 0);
	return out;
}

const typesOf = (node: Record<string, unknown>): string[] => {
	const t = node["@type"];
	return (Array.isArray(t) ? t : [t]).filter(
		(x): x is string => typeof x === "string",
	);
};

const text = (value: unknown): string | undefined =>
	typeof value === "string" && squash(value) !== ""
		? squash(value).slice(0, MAX_QUOTE)
		: undefined;

function businessNode(
	pages: readonly ReadPage[],
): { node: Record<string, unknown>; url: string } | undefined {
	for (const page of pages)
		for (const data of page.words.json_ld)
			for (const node of nodes(data))
				if (typesOf(node).some((t) => BUSINESS_TYPE.test(t)))
					return { node, url: page.url };
	return undefined;
}

function namesOf(value: unknown): string[] {
	const list = Array.isArray(value) ? value : [value];
	const out: string[] = [];
	for (const v of list.slice(0, 40)) {
		const name =
			text(v) ??
			(v !== null && typeof v === "object"
				? text((v as Record<string, unknown>).name)
				: undefined);
		if (name !== undefined && name.length <= 80 && !out.includes(name))
			out.push(name);
	}
	return out;
}

function fromData(
	pages: readonly ReadPage[],
	ctx: ExtractContext,
): Candidate[] {
	const found = businessNode(pages);
	if (found === undefined) return [];
	const { node, url } = found;
	const out: Candidate[] = [];
	const add = (path: ImportPath, value: unknown, quote: string) => {
		if (value !== undefined)
			out.push({
				path,
				value,
				quote: quote.slice(0, MAX_QUOTE),
				url,
				found: "data",
			});
	};
	const name = text(node.name);
	if (name !== undefined && name.length <= 80)
		add("business.name", name, `name: ${name}`);
	const address = node.address;
	if (
		address !== null &&
		typeof address === "object" &&
		!Array.isArray(address)
	) {
		const a = address as Record<string, unknown>;
		const country = countryOf(a.addressCountry);
		if (country !== undefined)
			add(
				"locale.default_country",
				country,
				`addressCountry: ${text(a.addressCountry) ?? text((a.addressCountry as Record<string, unknown>)?.name) ?? country}`,
			);
		const parts = [
			a.streetAddress,
			a.addressLocality,
			a.addressRegion,
			a.postalCode,
		]
			.map(text)
			.filter((p): p is string => p !== undefined);
		const line = parts.join(", ");
		if (parts.length >= 2 && line.length <= 200)
			add("website.contact.address", line, `address: ${line}`);
	} else if (text(address) !== undefined) {
		const line = text(address) ?? "";
		if (line.length <= 200)
			add("website.contact.address", line, `address: ${line}`);
	}
	const country = out.find((c) => c.path === "locale.default_country")?.value as
		| string
		| undefined;
	const tel = text(node.telephone);
	if (tel !== undefined)
		add(
			"website.contact.phone_e164",
			phoneIn(tel, ctx.country ?? country),
			`telephone: ${tel}`,
		);
	const email = text(node.email);
	if (email !== undefined)
		add(
			"website.contact.email",
			emailIn(email.replace(/^mailto:/i, "")),
			`email: ${email}`,
		);
	if (
		node.openingHoursSpecification !== undefined ||
		node.openingHours !== undefined
	) {
		const weekly = hoursFromSchema(
			node.openingHoursSpecification,
			node.openingHours,
		);
		const said = JSON.stringify(
			node.openingHours ?? node.openingHoursSpecification,
		).slice(0, MAX_QUOTE - 20);
		add("hours.weekly", weekly, `openingHours: ${said}`);
	}
	const areas = namesOf(node.areaServed);
	if (areas.length > 0) {
		const list = areas.join(", ");
		add(
			"topics.service_area",
			topicValue(`We work in ${list}.`, ctx),
			`areaServed: ${list}`,
		);
	}
	return out;
}

// --- the page's words --------------------------------------------------------------------

interface Section {
	readonly heading: string;
	readonly level: number;
	readonly blocks: readonly Block[];
}

/** The blocks under each heading, up to the next heading of the same level or above. */
function sections(words: PageWords): Section[] {
	const out: Section[] = [];
	const all = words.blocks;
	for (const [i, block] of all.entries()) {
		if (block.kind !== "heading") continue;
		const under: Block[] = [];
		for (const next of all.slice(i + 1, i + 60)) {
			if (next.kind === "heading" && next.level <= block.level) break;
			if (next.kind === "text") under.push(next);
		}
		out.push({ heading: block.text, level: block.level, blocks: under });
	}
	return out;
}

/** The first sentence of a block that matches, or the whole block when it is short. */
function sentenceWith(block: string, pattern: RegExp): string | undefined {
	if (
		block.length <= MAX_QUOTE &&
		block.length >= MIN_TOPIC &&
		pattern.test(block) &&
		block.split(/(?<=[.!?])\s+/).length <= 3
	)
		return block;
	for (const sentence of block.split(/(?<=[.!?])\s+/))
		if (
			sentence.length >= MIN_TOPIC &&
			sentence.length <= MAX_QUOTE &&
			pattern.test(sentence)
		)
			return sentence;
	return undefined;
}

interface TopicRule {
	readonly path: ImportPath;
	readonly heading: RegExp;
	readonly sentence: RegExp;
}

const TOPICS: readonly TopicRule[] = [
	{
		path: "topics.emergency_policy",
		heading: /emergenc|after[- ]hours|24\/7/i,
		sentence: /\bemergenc|\b24\/7\b|after[- ]hours/i,
	},
	{
		path: "topics.estimate_process",
		heading: /estimate|quote/i,
		sentence: /\bestimates?\b/i,
	},
	{
		path: "topics.payment_methods",
		heading: /payment|financing|how to pay/i,
		sentence:
			/\bwe accept\b|\bpayments?\b.*\b(?:cash|cheque|check|credit|debit|e-?transfer|visa|mastercard|financing)\b/i,
	},
	{
		path: "topics.delivery",
		heading: /deliver|pick ?up/i,
		sentence: /\bdeliver(?:y|ies)?\b|\bpick ?up\b/i,
	},
	{
		path: "topics.returns",
		heading: /return|refund/i,
		sentence: /\breturns?\b.*\b(?:days|policy|refund)|\brefunds?\b/i,
	},
	{
		path: "topics.warranty",
		heading: /warrant|guarantee/i,
		sentence: /\bwarrant(?:y|ies|ed)\b|\bguarantee/i,
	},
];

const AREA_HEADING =
	/service areas?|areas? (?:we )?serve|where we work|communities|locations? (?:we )?serve/i;
const AREA_SENTENCE =
	/\b(?:proudly )?serving\b|\bwe serve\b|\bservice areas?\b|\bareas? we (?:serve|cover)\b|\bwe (?:cover|work in|work throughout)\b/i;
const SERVICES_HEADING =
	/^(?:our )?services$|what we do|^services we offer|^our work$/i;
const DAY_WORD =
	/\b(?:mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b|\bweekdays\b|\bweekends\b|\bdaily\b/i;

/** Runs of consecutive short text blocks that name a day, joined with "; ". */
function hourRuns(blocks: readonly Block[]): string[] {
	const out: string[] = [];
	let run: string[] = [];
	const end = () => {
		if (run.length > 0) out.push(run.join("; ").slice(0, MAX_QUOTE));
		run = [];
	};
	for (const block of blocks) {
		if (
			block.kind === "text" &&
			block.text.length <= 160 &&
			DAY_WORD.test(block.text)
		)
			run.push(block.text);
		else end();
	}
	end();
	return out;
}

function fromWords(
	pages: readonly ReadPage[],
	ctx: ExtractContext,
	country: string | undefined,
): Candidate[] {
	const out: Candidate[] = [];
	const has = (path: ImportPath) => out.some((c) => c.path === path);
	const add = (
		path: ImportPath,
		value: unknown,
		quote: string,
		url: string,
	) => {
		if (value !== undefined && !has(path))
			out.push({
				path,
				value,
				quote: quote.slice(0, MAX_QUOTE),
				url,
				found: "words",
			});
	};
	for (const page of pages) {
		const all = sections(page.words);
		// Hours: each run of short lines that name days, read together, so a week written one
		// line a day is read whole or not at all.
		for (const run of hourRuns(page.words.blocks)) {
			const weekly = parseHoursText(run);
			if (weekly === undefined) continue;
			add("hours.weekly", weekly, run, page.url);
			add("topics.hours", topicValue(run, ctx), run, page.url);
		}
		// Services: the list or first paragraph under a services heading.
		for (const s of all) {
			if (!SERVICES_HEADING.test(s.heading)) continue;
			const short = s.blocks
				.filter((b) => b.text.length >= 3 && b.text.length <= 80)
				.slice(0, 12);
			if (short.length >= 2) {
				const items = [
					...new Set(short.map((b) => b.text.replace(/[.:;,]$/, ""))),
				];
				add(
					"topics.services",
					topicValue(`${items.join(", ")}.`, ctx),
					items.join("; "),
					page.url,
				);
			} else {
				const first = s.blocks.find(
					(b) => b.text.length >= MIN_TOPIC && b.text.length <= MAX_QUOTE,
				);
				if (first !== undefined)
					add(
						"topics.services",
						topicValue(first.text, ctx),
						first.text,
						page.url,
					);
			}
		}
		// Service area: under its heading, else a sentence that says where.
		for (const s of all) {
			if (!AREA_HEADING.test(s.heading)) continue;
			const first = s.blocks.find(
				(b) => b.text.length >= MIN_TOPIC && b.text.length <= MAX_QUOTE,
			);
			if (first !== undefined)
				add(
					"topics.service_area",
					topicValue(first.text, ctx),
					first.text,
					page.url,
				);
		}
		for (const block of page.words.blocks) {
			if (block.kind !== "text") continue;
			const sentence = sentenceWith(block.text, AREA_SENTENCE);
			if (sentence !== undefined)
				add(
					"topics.service_area",
					topicValue(sentence, ctx),
					sentence,
					page.url,
				);
		}
		// Policies: under their heading, else a sentence that names them.
		for (const rule of TOPICS) {
			for (const s of all) {
				if (!rule.heading.test(s.heading)) continue;
				const first = s.blocks.find(
					(b) => b.text.length >= MIN_TOPIC && b.text.length <= MAX_QUOTE,
				);
				if (first !== undefined)
					add(rule.path, topicValue(first.text, ctx), first.text, page.url);
			}
			for (const block of page.words.blocks) {
				if (block.kind !== "text") continue;
				const sentence = sentenceWith(block.text, rule.sentence);
				if (sentence !== undefined)
					add(rule.path, topicValue(sentence, ctx), sentence, page.url);
			}
		}
		// Contact: tel: and mailto: links, then a number beside "call" or "phone".
		for (const link of page.words.links) {
			const href = link.href.trim();
			if (/^tel:/i.test(href)) {
				let raw: string;
				try {
					raw = decodeURIComponent(href.slice(4)).slice(0, 40);
				} catch {
					continue;
				}
				add(
					"website.contact.phone_e164",
					phoneIn(raw, ctx.country ?? country),
					link.text === "" ? raw : link.text,
					page.url,
				);
			} else if (/^mailto:/i.test(href)) {
				const raw = href.slice(7).split("?")[0] ?? "";
				add(
					"website.contact.email",
					emailIn(raw),
					link.text === "" ? raw : link.text,
					page.url,
				);
			}
		}
		for (const block of page.words.blocks) {
			if (block.kind !== "text" || block.text.length > 200) continue;
			if (/\b(?:call|phone|tel|telephone)\b/i.test(block.text))
				add(
					"website.contact.phone_e164",
					phoneIn(block.text, ctx.country ?? country),
					block.text,
					page.url,
				);
		}
	}
	return out;
}

const GENERIC_TITLE =
	/^(?:home|homepage|welcome|index|main|contact(?: us)?|about(?: us)?|services)$/i;

/** The name from the site name, else the part of the title every page shares. */
function nameFromTitles(pages: readonly ReadPage[]): Candidate | undefined {
	for (const page of pages) {
		const site = page.words.site_name;
		if (site !== undefined && site.length <= 80)
			return {
				path: "business.name",
				value: site,
				quote: site,
				url: page.url,
				found: "words",
			};
	}
	const titled = pages.filter((p) => p.words.title !== undefined);
	if (titled.length === 0) return undefined;
	const split = (title: string) =>
		title
			.split(/\s+[|•·:–—-]\s+/)
			.map((part) => part.trim())
			.filter(
				(part) => part !== "" && !GENERIC_TITLE.test(part) && part.length <= 80,
			);
	const first = titled[0];
	if (first === undefined) return undefined;
	const parts = split(first.words.title ?? "");
	const shared =
		titled.length > 1
			? parts.filter((part) =>
					titled.every((p) => split(p.words.title ?? "").includes(part)),
				)
			: parts.length === 1
				? parts
				: [];
	const name = shared[0];
	return name === undefined
		? undefined
		: {
				path: "business.name",
				value: name,
				quote: first.words.title ?? name,
				url: first.url,
				found: "words",
			};
}

/** Every candidate the pages give, at most one per path: structured data first, then words. */
export function extractFacts(
	pages: readonly ReadPage[],
	ctx: ExtractContext,
): Candidate[] {
	const data = fromData(pages, ctx);
	const country = data.find((c) => c.path === "locale.default_country")
		?.value as string | undefined;
	const words = fromWords(pages, ctx, country);
	const name = nameFromTitles(pages);
	const all = [...data, ...words, ...(name === undefined ? [] : [name])];
	const out: Candidate[] = [];
	for (const path of IMPORT_PATHS) {
		const one = all.find((c) => c.path === path);
		if (one !== undefined) out.push(one);
	}
	return out;
}

/** Whether a quote is really on one of the pages: in one block's words, or a link's. */
export function quoteOnPage(page: PageWords, quote: string): boolean {
	const q = squash(quote);
	if (q.length < 2) return false;
	return (
		page.blocks.some((b) => b.text.includes(q)) ||
		page.links.some((l) => l.text.includes(q)) ||
		(page.title ?? "").includes(q) ||
		(page.site_name ?? "").includes(q)
	);
}
