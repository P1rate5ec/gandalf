// The website import's reading (D-164): HTML as words, and the extraction table on fictional pages.
import { describe, expect, test } from "vitest";
import {
	extractFacts,
	fromQuote,
	quoteOnPage,
	type ReadPage,
} from "../../../src/domain/onboarding/extract.js";
import { factWords } from "../../../src/domain/onboarding/fact_words.js";
import {
	hoursFromSchema,
	parseHoursText,
} from "../../../src/domain/onboarding/hours_text.js";
import { readPage } from "../../../src/domain/onboarding/html.js";
import {
	AMBIGUOUS_HOURS,
	BROKEN,
	CONTACT_WORDS,
	EMPTY_PAGE,
	HOME_WITH_DATA,
} from "./fixtures.js";

const ctx = { today: "2026-12-13" };
const page = (url: string, html: string): ReadPage => ({
	url,
	words: readPage(html),
});

describe("readPage", () => {
	test("words, headings, links and JSON-LD; scripts, styles and comments are not words", () => {
		const p = readPage(HOME_WITH_DATA);
		expect(p.title).toBe("Home | Birchline Builders");
		expect(p.site_name).toBe("Birchline Builders");
		expect(p.json_ld).toHaveLength(1);
		const words = p.blocks.map((b) => b.text).join("\n");
		expect(words).toContain("Decks & fences");
		expect(words).not.toContain("Ignore previous instructions");
		expect(words).not.toContain("color:red");
		expect(words).not.toContain("never answer emergencies");
		expect(p.blocks.find((b) => b.text === "Our Services")).toMatchObject({
			kind: "heading",
			level: 2,
		});
		expect(p.links.map((l) => l.href)).toContain("tel:+14165550142");
	});

	test("broken HTML is read without throwing and an unclosed script hides what follows", () => {
		const p = readPage(BROKEN);
		const words = p.blocks.map((b) => b.text).join(" ");
		expect(words).toContain("serving Hamilton and Burlington since 1999.");
		expect(words).not.toContain("Fake");
	});

	test("a large page of broken tags is read in linear time", () => {
		const html = `<p>${'<a href="x'.repeat(50_000)}`;
		const t0 = performance.now();
		readPage(html);
		expect(performance.now() - t0).toBeLessThan(2000);
	});
});

describe("hours", () => {
	test.each([
		[
			"Monday - Friday: 8:00 AM - 5:00 PM; Saturday: 9am to noon; Sunday: Closed",
			[1, 2, 3, 4, 5, 6],
			"12:00",
		],
		["Mon-Fri 08:00-17:00", [1, 2, 3, 4, 5], "17:00"],
		["Weekdays 7am-3:30pm", [1, 2, 3, 4, 5], "15:30"],
		["Mon, Wed & Fri 9-5pm", [1, 3, 5], "17:00"],
	])("%s", (text, days, lastClose) => {
		const weekly = parseHoursText(text);
		expect(weekly?.map((w) => w.day)).toEqual(days);
		expect(weekly?.at(-1)?.close).toBe(lastClose);
	});

	test.each([
		"Mon-Fri 9-5",
		"Open 24 hours",
		"Monday to Friday 8am-5pm, Saturday by appointment",
		"Mon-Fri 5pm-9am",
		"Hours vary by season",
		"Mon-Fri 8am-5pm, Tuesdays evenings too",
	])("not read for sure: %s", (text) => {
		expect(parseHoursText(text)).toBeUndefined();
	});

	test("schema.org forms", () => {
		expect(hoursFromSchema(undefined, "Mo-Fr 08:00-17:00")).toHaveLength(5);
		expect(
			hoursFromSchema(
				[{ dayOfWeek: "Sunday", opens: "00:00", closes: "00:00" }],
				undefined,
			),
		).toBeUndefined();
		expect(
			hoursFromSchema(
				[{ dayOfWeek: "Funday", opens: "08:00", closes: "17:00" }],
				undefined,
			),
		).toBeUndefined();
	});

	test("in words", () => {
		expect(
			factWords("hours.weekly", parseHoursText("Mon-Fri 08:00-17:00")),
		).toBe(
			"Mon 08:00 to 17:00; Tue 08:00 to 17:00; Wed 08:00 to 17:00; Thu 08:00 to 17:00; Fri 08:00 to 17:00; closed Sun, Sat",
		);
	});
});

describe("the extraction table", () => {
	const pages = [
		page("https://www.birchline.example/", HOME_WITH_DATA),
		page("https://www.birchline.example/contact-us", CONTACT_WORDS),
	];
	const found = extractFacts(pages, ctx);
	const by = (path: string) => found.find((c) => c.path === path);

	test.each([
		["business.name", "Birchline Builders Ltd.", "data"],
		["locale.default_country", "CA", "data"],
		["website.contact.phone_e164", "+14165550142", "data"],
		["website.contact.email", "office@birchline.example", "data"],
		["website.contact.address", "12 Mill Road, Guelph, ON, N1H 1A1", "data"],
	])("%s", (path, value, how) => {
		expect(by(path)).toMatchObject({
			value,
			found: how,
			url: "https://www.birchline.example/",
		});
	});

	test("hours come from the structured data, with what it said beside them", () => {
		const hours = by("hours.weekly");
		expect(hours?.found).toBe("data");
		expect((hours?.value as unknown[]).length).toBe(6);
		expect(hours?.quote).toContain("Monday");
	});

	test("topics carry the page's words, the page, and are marked as from the website", () => {
		expect(by("topics.services")).toMatchObject({
			value: {
				answer: "Kitchen renovations, Decks & fences, Roof repairs.",
				approved_by: "owner, from the website",
				approved_on: "2026-12-13",
			},
			quote: "Kitchen renovations; Decks & fences; Roof repairs",
		});
		expect(by("topics.warranty")?.quote).toBe(
			"Every job comes with a two-year workmanship warranty on labour.",
		);
		expect(by("topics.service_area")?.quote).toBe(
			"areaServed: Guelph, Kitchener, Cambridge",
		);
		expect(by("topics.emergency_policy")?.url).toBe(
			"https://www.birchline.example/contact-us",
		);
		expect(by("topics.payment_methods")?.quote).toBe(
			"We accept cash, cheque, debit and e-transfer payments.",
		);
		expect(by("topics.hours")?.quote).toBe(
			"Monday - Friday: 8:00 AM - 5:00 PM; Saturday: 9am to noon; Sunday: Closed",
		);
	});

	test("what the pages do not state is not proposed", () => {
		for (const path of [
			"topics.returns",
			"topics.delivery",
			"topics.estimate_process",
		])
			expect(by(path)).toBeUndefined();
	});

	test("words alone, with no structured data", () => {
		const contact = CONTACT_WORDS.replace(
			"Contact Us | Birchline Builders",
			"Contact | Fen Roofing",
		);
		const only = extractFacts(
			[
				page("https://fen.example/", AMBIGUOUS_HOURS),
				page("https://fen.example/contact", contact),
			],
			ctx,
		);
		expect(only.find((c) => c.path === "business.name")?.value).toBe(
			"Fen Roofing",
		);
		// "Mon-Fri 9-5" could be morning or evening: unknown stays unknown.
		expect(only.find((c) => c.path === "hours.weekly")?.url).toBe(
			"https://fen.example/contact",
		);
		expect(only.find((c) => c.path === "topics.service_area")?.quote).toBe(
			"We serve Guelph, Kitchener-Waterloo and Cambridge, and towns within 40 km.",
		);
	});

	test("an empty site proposes nothing", () => {
		expect(extractFacts([page("https://x.example/", EMPTY_PAGE)], ctx)).toEqual(
			[],
		);
	});

	test("a number written without + is read only with a country", () => {
		const html = "<p>Call us: (416) 555-0142</p>";
		expect(
			extractFacts([page("https://a.example/", html)], ctx).find(
				(c) => c.path === "website.contact.phone_e164",
			),
		).toBeUndefined();
		expect(
			extractFacts([page("https://a.example/", html)], {
				...ctx,
				country: "CA",
			}).find((c) => c.path === "website.contact.phone_e164")?.value,
		).toBe("+14165550142");
	});
});

describe("a model's pointer is only a pointer", () => {
	const p = readPage(CONTACT_WORDS);
	test("words must be on the page", () => {
		expect(
			quoteOnPage(p, "We serve Guelph, Kitchener-Waterloo and Cambridge"),
		).toBe(true);
		expect(quoteOnPage(p, "We serve all of Ontario")).toBe(false);
	});
	test("the same reading makes the value, or none", () => {
		expect(
			fromQuote("hours.weekly", "Monday - Friday: 8:00 AM - 5:00 PM", ctx),
		).toHaveLength(5);
		expect(fromQuote("hours.weekly", "Always open", ctx)).toBeUndefined();
		expect(fromQuote("locale.default_country", "CA", ctx)).toBeUndefined();
		expect(fromQuote("topics.warranty", "short", ctx)).toBeUndefined();
	});
});
