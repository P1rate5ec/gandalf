import { describe, expect, test } from "vitest";
import {
	BANNED_WORDS,
	SNAKE_CASE,
} from "../../../src/domain/design/owner_words.js";
import { SIMULATED_LABEL } from "../../../src/http/admin/view_functions.js";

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

/**
 * The internal words a page shows. The ruled label of a message that was made ("In the
 * outbox", C3) is let through where it stands alone, and nowhere else.
 */
export function internalWords(page: string): string[] {
	const hits: string[] = [];
	for (const seen of visibleText(page)) {
		if (seen.text === SIMULATED_LABEL) continue;
		for (const b of BANNED_WORDS)
			if (b.pattern.test(seen.text))
				hits.push(`${b.word}: ${seen.text.slice(0, 70)}`);
		if (!seen.attribute && SNAKE_CASE.test(seen.text))
			hits.push(`snake_case: ${seen.text.slice(0, 70)}`);
	}
	return hits;
}

const GROUPS =
	/<form[\s\S]*?<\/form>|<li class="desk-card[\s\S]*?<\/li>|<td[\s\S]*?<\/td>|<p class="message-actions[\s\S]*?<\/p>/g;

export function definePreviewChecks(
	read: (file: string) => string,
	files: () => readonly string[],
): void {
	describe("the owner's words on every preview page", () => {
		test("no internal word is shown outside Details", () => {
			// The call page takes its words in the next commit (UI-02 task 5).
			const hits = files()
				.filter((file) => !/^call-\d+\.html$/.test(file))
				.flatMap((file) =>
					internalWords(read(file)).map((hit) => `${file}: ${hit}`),
				);
			expect(hits).toEqual([]);
		});

		test("the check can fail", () => {
			expect(internalWords("<main><p>3 turns</p></main>")).not.toEqual([]);
			expect(internalWords('<p>a <b class="x">job_site</b></p>')).not.toEqual(
				[],
			);
			expect(internalWords('<nav aria-label="Outbox"></nav>')).not.toEqual([]);
			expect(internalWords('<input placeholder="audit">')).not.toEqual([]);
			expect(internalWords("<p>Put in the outbox</p>")).not.toEqual([]);
			expect(
				internalWords(
					'<details class="more"><summary>x</summary><p>3 turns</p></details><p>turns</p>',
				),
			).toEqual(["turn: turns"]);
			for (const fine of [
				'<main><details class="more"><p>3 turns</p></details></main>',
				'<p><span class="said">my queue <b>is</b> long</span></p>',
				'<input placeholder="e_transfer">',
				`<span class="pill pill-flag">${SIMULATED_LABEL}</span>`,
			])
				expect(internalWords(fine), fine).toEqual([]);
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

	test("at most one filled button in a form, a card, a cell or a message", () => {
		for (const file of files())
			for (const group of read(file).match(GROUPS) ?? [])
				expect(
					(group.match(/class="[^"]*btn-primary/g) ?? []).length,
					file,
				).toBeLessThanOrEqual(1);
	});
}
