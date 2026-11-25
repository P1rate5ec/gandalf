import { gzipSync } from "node:zlib";
import { describe, expect, test } from "vitest";
import {
	BANNED_WORDS,
	SNAKE_CASE,
} from "../../../src/domain/design/owner_words.js";
import { claimsAboutSending, withoutTestMode } from "../http/page_claims.js";

/*
 * Checks on every page `pnpm ui:preview` wrote (UI-02). Called from ui_preview.test.ts, which
 * builds the preview once. They read the files as text; the layout checks open them.
 */

const VOID = new Set(["meta", "input", "br", "img", "path", "rect", "circle"]);

interface Seen {
	readonly text: string;
	/** An attribute a person hears or reads (aria-label, placeholder), not text on the page. */
	readonly attribute: boolean;
}

const plainText = (text: string): string =>
	text
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&quot;", '"')
		.replaceAll("&#39;", "'")
		.replaceAll("&amp;", "&");

/**
 * What a person sees on a page, outside Details and outside a person's own words: text nodes,
 * `aria-label` and `placeholder`. The style sheet, `details.more` and `.said` are left out
 * with everything inside them.
 */
export function visibleText(page: string): Seen[] {
	const out: Seen[] = [];
	const stack: { tag: string; skip: boolean }[] = [];
	const skipping = () => stack.some((e) => e.skip);
	for (const m of page.matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g)) {
		const [, close, rawTag, attrs = "", text] = m;
		if (text !== undefined) {
			const seen = plainText(text).replace(/\s+/g, " ").trim();
			if (seen !== "" && !skipping())
				out.push({ text: seen, attribute: false });
			continue;
		}
		const tag = (rawTag ?? "").toLowerCase();
		if (close === "/") {
			const at = stack.map((e) => e.tag).lastIndexOf(tag);
			if (at >= 0) stack.length = at;
			continue;
		}
		const classes = /\sclass="([^"]*)"/.exec(attrs)?.[1]?.split(" ") ?? [];
		const skip =
			tag === "style" ||
			classes.includes("said") ||
			(tag === "details" && classes.includes("more"));
		if (!skip && !skipping())
			for (const a of attrs.matchAll(/\s(?:aria-label|placeholder)="([^"]*)"/g))
				out.push({ text: plainText(a[1] ?? ""), attribute: true });
		if (!VOID.has(tag) && !attrs.trimEnd().endsWith("/"))
			stack.push({ tag, skip });
	}
	return out;
}

/** The internal words a page shows. */
export function internalWords(page: string): string[] {
	const hits: string[] = [];
	for (const seen of visibleText(page)) {
		for (const b of BANNED_WORDS)
			if (b.pattern.test(seen.text))
				hits.push(`${b.word}: ${seen.text.slice(0, 70)}`);
		if (!seen.attribute && SNAKE_CASE.test(seen.text))
			hits.push(`snake_case: ${seen.text.slice(0, 70)}`);
	}
	return hits;
}

/** A record's id. */
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * Words of the page's own that stand alone and begin in lower case: pills, hints, what a box
 * is called, buttons, links in a cell, and the values of label and status cells.
 */
export function lowerCaseAlone(page: string): string[] {
	const body = page.replace(/<style>[\s\S]*?<\/style>/, "");
	const places = [
		/<span class="pill[^"]*">([^<]+)</g,
		/<p class="hint">([^<]+)</g,
		/<label class="field"><span>([^<]+)</g,
		/<option value="[^"]*"(?: selected)?>([^<]+)</g,
		/<button[^>]*>([^<]+)</g,
		/<td [^>]*class="c-(?:label|status|flags|num|time)[^"]*">(?:<span class="cell-(?:text|main)">)*([^<]+)</g,
		/<td [^>]*><(?:span class="cell-text"><)?a href="[^"]*">([^<]+)</g,
		/<span class="cell-sub">([^<]+)</g,
		/<span class="feed-what">([^<]+)</g,
		/<dd(?![^>]*class="mono)[^>]*>([^<]+)</g,
		/<ul class="work"[^>]*>(?:<li><a[^>]*>([^<]+)<)/g,
	];
	return places.flatMap((place) =>
		[...body.matchAll(place)]
			.map((m) => (m[1] ?? "").trim())
			// A record's id is typed into the page's forms as it stands (C9).
			.filter((shown) => /^\p{Ll}/u.test(shown) && !ID.test(shown)),
	);
}

/** The boxes of a page that only a placeholder, or nothing, says the name of. */
export function unnamedBoxes(page: string): string[] {
	const body = page
		.replace(/<style>[\s\S]*?<\/style>/, "")
		.replace(/<label class="field"><span>[^<]+<\/span>[\s\S]*?<\/label>/g, "");
	return (
		body.match(/<(?:input|select|textarea)\b(?![^>]*type="hidden")[^>]*>/g) ??
		[]
	).filter((box) => !/type="file"|<select name="stage" aria-label/.test(box));
}

const GROUPS =
	/<form[\s\S]*?<\/form>|<li class="desk-card[\s\S]*?<\/li>|<td[\s\S]*?<\/td>|<p class="(?:message-actions|page-links)[\s\S]*?<\/p>/g;

/** The most filled buttons any one group of a page holds. */
export const filledInAGroup = (page: string): number =>
	Math.max(
		0,
		...(page.match(GROUPS) ?? []).map(
			(group) => (group.match(/class="[^"]*btn-primary/g) ?? []).length,
		),
	);

/** A record's page, or a form opened from a list. */
const RECORD =
	/^(?:[a-z-]+-\d+|(?:estimates|invoices|suppliers)-new|price-book-import)\.html$/;
/** A form opened from a record's page. */
const RECORD_FORM = /^[a-z-]+-\d+-[a-z-]+\.html$/;

const CLOCK_STATE =
	/^(?:functions|follow-ups)-(?:test-mode|sending-on|late)\.html$/;

/** How many taps each page is from `start`, following the links of each page's text. */
export function tapsFrom(
	start: string,
	html: (file: string) => string,
): Map<string, number> {
	const depth = new Map([[start, 0]]);
	const queue = [start];
	for (let file = queue.shift(); file !== undefined; file = queue.shift())
		for (const [, href] of html(file).matchAll(
			/\shref="([a-z0-9-]+\.html)"/g,
		)) {
			if (href === undefined || depth.has(href)) continue;
			depth.set(href, (depth.get(file) ?? 0) + 1);
			queue.push(href);
		}
	return depth;
}

export function definePreviewChecks(
	read: (file: string) => string,
	files: () => readonly string[],
): void {
	describe("the owner's words on every preview page", () => {
		test("no internal word is shown outside Details", () => {
			const hits = files().flatMap((file) =>
				internalWords(read(file)).map((hit) => `${file}: ${hit}`),
			);
			expect(hits).toEqual([]);
		});

		test("no page claims that something was sent, or that nothing is", () => {
			const hits = files().flatMap((file) =>
				claimsAboutSending(
					file.endsWith("-test-mode.html")
						? withoutTestMode(read(file))
						: read(file),
				).map((hit) => `${file}: ${hit}`),
			);
			expect(hits).toEqual([]);
			for (const claim of [
				"Nothing here is sent.",
				"Nothing on this page is posted, sent or charged.",
				"draft, not sent",
				"none of its own; sent together with number 3",
			])
				expect(claimsAboutSending(`<p>${claim}</p>`), claim).not.toEqual([]);
			for (const fine of [
				"Sending: not known",
				"Nothing is waiting.",
				"Until then nothing counts as sent.",
				"Accepted by the customer",
			])
				expect(claimsAboutSending(`<p>${fine}</p>`), fine).toEqual([]);
		});

		test("the two pages of the clock are shown in each state it can be in", () => {
			const all = [
				"The clock is not running",
				"Last ran 2 minutes ago",
				"Warning: last ran 11 minutes ago. The database did not answer.",
				"Test mode: nothing is sent",
				"Sending: on",
				"Sending: not known",
			];
			for (const page of ["functions", "follow-ups"])
				for (const [state, said] of [
					["", [0, 5]],
					["-test-mode", [1, 3]],
					["-sending-on", [1, 4]],
					["-late", [2, 5]],
				] as const) {
					const file = `${page}${state}.html`;
					expect(files()).toContain(file);
					const text = read(file);
					const shown = all.flatMap((line, i) =>
						text.includes(line) ? [i] : [],
					);
					expect(shown, file).toEqual([...said]);
					expect(text, file).toContain(">Prepared</span>");
				}
		});

		test("the check can fail", () => {
			expect(internalWords("<main><p>3 turns</p></main>")).not.toEqual([]);
			expect(internalWords('<p>a <b class="x">job_site</b></p>')).not.toEqual(
				[],
			);
			expect(internalWords('<nav aria-label="Outbox"></nav>')).not.toEqual([]);
			expect(internalWords('<input placeholder="audit">')).not.toEqual([]);
			expect(internalWords("<p>In the outbox</p>")).not.toEqual([]);
			expect(
				internalWords(
					'<details class="more"><summary>x</summary><p>3 turns</p></details><p>turns</p>',
				),
			).toEqual(["turn: turns"]);
			for (const fine of [
				'<main><details class="more"><p>3 turns</p></details></main>',
				'<p><span class="said">my queue <b>is</b> long</span></p>',
				'<input placeholder="e_transfer">',
				'<span class="pill pill-flag">Prepared</span>',
			])
				expect(internalWords(fine), fine).toEqual([]);
		});

		test("what stands alone begins with a capital", () => {
			const hits = files().flatMap((file) =>
				lowerCaseAlone(read(file)).map((hit) => `${file}: ${hit}`),
			);
			expect(hits).toEqual([]);
			expect(
				lowerCaseAlone('<span class="pill pill-mint">open</span>'),
			).toEqual(["open"]);
			expect(
				lowerCaseAlone(
					'<td role="cell" class="c-label"><span class="cell-text">off</span></td>',
				),
			).toEqual(["off"]);
		});

		test("every box says above it what it is for", () => {
			for (const file of files())
				expect(unnamedBoxes(read(file)), file).toEqual([]);
			expect(unnamedBoxes('<input name="a" placeholder="what">')).toHaveLength(
				1,
			);
		});

		test("a mark the program left is not shown as the owner's words, nor a missing part as a dash in a sentence", () => {
			for (const file of files()) {
				const page = read(file);
				expect(page, file).not.toContain("entered by the owner");
				expect(page, file).not.toMatch(/<p class="lede">[^<]*, -</);
				expect(page, file).not.toContain(">Fact<");
			}
			expect(read("estimate-1.html")).toContain(">Typed by you<");
			expect(read("stock-1.html")).toContain("<dt>Condition</dt>");
			expect(read("inquiry-1.html")).toContain('<p class="lede">Pasted.</p>');
		});

		test("the owner is spoken to, and a page is called one thing", () => {
			for (const file of files()) {
				const page = read(file);
				for (const seen of visibleText(page))
					expect(seen.text, file).not.toMatch(/\bthe owner\b/i);
				const tab =
					/<nav class="tabs"[\s\S]*?aria-current="page"[^>]*>([^<]+)</.exec(
						page,
					)?.[1];
				if (tab === undefined || !/<nav class="tabs"/.test(page)) continue;
				expect(/<h1>([^<]+)</.exec(page)?.[1], file).toBe(tab);
				expect(/<title>([^<]+) - Nick AI OS</.exec(page)?.[1], file).toBe(tab);
			}
		});

		test("the pages are filled: a record of each kind, and no list of the office or the shop is empty", () => {
			for (const kind of [
				"call",
				"contact",
				"estimate",
				"job",
				"change-order",
				"invoice",
				"supplier",
				"stock",
				"inquiry",
			])
				expect(files(), kind).toContain(`${kind}-1.html`);
			for (const list of [
				"estimates",
				"jobs",
				"invoices",
				"money",
				"suppliers",
				"price-book",
				"resale-stock",
				"resale-buying",
				"resale-sales",
				"resale-inquiries",
				"unanswered",
				"assistant",
			])
				expect(
					read(`${list}.html`).match(/<tr role="row"|<li class="desk-card/g)
						?.length ?? 0,
					list,
				).toBeGreaterThan(0);
		});

		test("the check reads the pages: each shows words, and Details holds some", () => {
			for (const file of files())
				expect(visibleText(read(file)).length, file).toBeGreaterThan(20);
			expect(
				files().some((file) => read(file).includes('<details class="more">')),
			).toBe(true);
		});

		test("a person's own words are kept apart only where a record holds them", () => {
			expect(read("tasks.html")).toContain('<span class="said">');
			for (const file of ["more.html", "settings.html", "functions.html"])
				expect(read(file), file).not.toContain('class="said"');
		});
	});

	test("at most one filled button in a form, a card, a cell, a message or a row of links", () => {
		for (const file of files())
			expect(filledInAGroup(read(file)), file).toBeLessThanOrEqual(1);
		const filled = '<a href="/x" class="btn btn-primary">x</a>';
		expect(filledInAGroup(`<p class="page-links">${filled}${filled}</p>`)).toBe(
			2,
		);
		expect(filledInAGroup(`<p class="page-links">${filled}</p>`)).toBe(1);
		expect(files().some((file) => filledInAGroup(read(file)) === 1)).toBe(true);
	});

	test("a page is under 60 KB compressed", () => {
		for (const file of files())
			expect(gzipSync(read(file)).length, file).toBeLessThanOrEqual(60 * 1024);
	});

	test.each([
		["phone", /<nav class="rail"[\s\S]*?<\/nav>/],
		["desk", /<nav class="bar"[\s\S]*?<\/nav>/],
	])(
		"%s: every list two taps from Home, every record three, a form of a record four",
		(name, hidden) => {
			for (const file of files())
				expect(read(file).match(hidden), file).not.toBeNull();
			const depth = tapsFrom("index.html", (file) =>
				read(file).replace(hidden, ""),
			);
			// More is the phone's list of places; a desk has every place in the rail.
			const off =
				name === "desk" ? ["not-found.html", "more.html"] : ["not-found.html"];
			// The clock's pages in another state: the same addresses at another time.
			for (const file of files().filter(
				(f) => !off.includes(f) && !CLOCK_STATE.test(f),
			))
				expect(depth.get(file) ?? 99, file).toBeLessThanOrEqual(
					RECORD_FORM.test(file) ? 4 : RECORD.test(file) ? 3 : 2,
				);
		},
	);

	test("nothing takes the keyboard out of order", () => {
		for (const file of files()) {
			expect(read(file), file).not.toMatch(
				/tabindex="[1-9]|\saccesskey=|<[^>]*\son[a-z]+=/,
			);
			expect(read(file), file).toMatch(
				/<body>\s*<a href="#main" class="skip">/,
			);
		}
	});
}
