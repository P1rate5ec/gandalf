/**
 * Static checks on a rendered inspection page (shared by the design and hostile-input tests).
 * They read the HTML as text: the pages are server-rendered strings with no script, so what is
 * in the string is what the browser gets.
 */

/** Every element the inspection pages may contain. Anything else is a defect or an injection. */
export const ALLOWED_TAGS = new Set([
	"html",
	"head",
	"meta",
	"title",
	"style",
	"body",
	"a",
	"div",
	"header",
	"nav",
	"main",
	"footer",
	"section",
	"aside",
	"ul",
	"ol",
	"li",
	"p",
	"span",
	"b",
	"small",
	"details",
	"summary",
	"time",
	"h1",
	"h2",
	"table",
	"caption",
	"thead",
	"tbody",
	"tr",
	"th",
	"td",
	"dl",
	"dt",
	"dd",
	"svg",
	"path",
	"rect",
	"circle",
]);

/** Tag names opened or closed in the document, in order. */
export function tagNames(body: string): string[] {
	return [...body.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9-]*)/g)].map((m) =>
		(m[1] ?? "").toLowerCase(),
	);
}

/** The text of the one inline stylesheet. */
export function stylesheetOf(body: string): string {
	const start = body.indexOf("<style>");
	const end = body.indexOf("</style>");
	if (start < 0 || end < start) return "";
	return body.slice(start + "<style>".length, end);
}

/**
 * Problems that must never appear on any page, whatever the data: active content,
 * external requests, form controls, handlers in tags, more than one stylesheet.
 */
export function activeContentProblems(body: string): string[] {
	const problems: string[] = [];
	const lower = body.toLowerCase();
	for (const needle of [
		"<script",
		"<img",
		"<link",
		"<iframe",
		"<form",
		"<input",
		"<button",
		"<object",
		"<embed",
		"<use",
		"<image",
		"<foreignobject",
		"<base",
	]) {
		if (lower.includes(needle)) problems.push(`contains ${needle}`);
	}
	if (/<[^>]*\son[a-z]+\s*=/i.test(body))
		problems.push("an inline event handler inside a tag");
	if (
		/<[^>]*\s(?:href|src|action|xlink:href)\s*=\s*["']?\s*javascript:/i.test(
			body,
		)
	)
		problems.push("a javascript: URL in an attribute");
	const styleOpen = (lower.match(/<style[\s>]/g) ?? []).length;
	const styleClose = (lower.match(/<\/style>/g) ?? []).length;
	if (styleOpen !== 1 || styleClose !== 1)
		problems.push(`style elements: ${styleOpen} open, ${styleClose} close`);
	const css = stylesheetOf(body).toLowerCase();
	for (const needle of [
		"url(",
		"@import",
		"@font-face",
		"http://",
		"https://",
		"expression(",
	]) {
		if (css.includes(needle)) problems.push(`stylesheet contains ${needle}`);
	}
	for (const name of tagNames(body)) {
		if (!ALLOWED_TAGS.has(name)) problems.push(`unexpected element <${name}>`);
	}
	for (const m of body.matchAll(/\s(?:href|src)="([^"]*)"/g)) {
		const target = m[1] ?? "";
		if (!(target.startsWith("/") || target.startsWith("#")))
			problems.push(`non-internal link ${target}`);
		if (target.startsWith("//")) problems.push(`protocol-relative ${target}`);
	}
	return problems;
}

/** Accessibility and structure problems on a full page. */
export function structureProblems(body: string): string[] {
	const problems: string[] = [];
	const h1 = (body.match(/<h1[\s>]/g) ?? []).length;
	if (h1 !== 1) problems.push(`${h1} h1 elements`);
	for (const needle of [
		"<header",
		'<main id="main"',
		"<footer",
		'lang="en"',
		'name="viewport"',
	]) {
		if (!body.includes(needle)) problems.push(`missing ${needle}`);
	}
	const navs = body.match(/<nav\b[^>]*>/g) ?? [];
	if (navs.length === 0) problems.push("no nav");
	for (const nav of navs) {
		if (!/\saria-label="[^"]+"/.test(nav)) problems.push(`unlabelled ${nav}`);
	}
	if (/<[^>]*\stabindex="[1-9]/.test(body)) problems.push("a tabindex above 0");
	for (const m of body.matchAll(/<svg\b[^>]*>/g)) {
		const tag = m[0];
		if (
			!tag.includes('aria-hidden="true"') ||
			!tag.includes('focusable="false"')
		)
			problems.push(`svg not hidden from assistive technology: ${tag}`);
		if (/\shref=/.test(tag)) problems.push("svg with href");
	}
	for (const m of body.matchAll(/<th\b[^>]*>/g)) {
		if (!/\sscope="(col|row)"/.test(m[0])) problems.push(`th without scope`);
	}
	const tables = (body.match(/<table[\s>]/g) ?? []).length;
	const captions = (body.match(/<table[^>]*>\s*<caption>/g) ?? []).length;
	if (tables !== captions)
		problems.push(`${tables} tables, ${captions} with a caption first`);
	// Status is never colour alone: every pill carries its own text.
	const pillOpen = (body.match(/class="pill[\s"]/g) ?? []).length;
	const pills = [...body.matchAll(/<span class="pill[^"]*">([^<]*)<\/span>/g)];
	if (pills.length !== pillOpen)
		problems.push(`${pillOpen} pills, ${pills.length} with plain text content`);
	for (const p of pills) {
		if ((p[1] ?? "").trim() === "") problems.push("an empty pill");
	}
	return problems;
}

/** The `href` of every link marked `aria-current="page"`. */
export function currentPageLinks(body: string): string[] {
	return [...body.matchAll(/<a href="([^"]*)"[^>]*aria-current="page"/g)].map(
		(m) => m[1] ?? "",
	);
}

/** One style rule of the stylesheet: the at-rule it sits in (or null), its selector, its body. */
export interface CssRule {
	readonly at: string | null;
	readonly selector: string;
	readonly body: string;
}

/**
 * The stylesheet's rules, one level of nesting deep (rules inside `@media` and the
 * steps of `@keyframes` are returned with their at-rule). Comments are removed first.
 */
export function cssRules(css: string): CssRule[] {
	const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
	const rules: CssRule[] = [];
	let i = 0;
	const block = (from: number): number => {
		let depth = 0;
		for (let j = from; j < text.length; j++) {
			if (text[j] === "{") depth++;
			else if (text[j] === "}") {
				depth--;
				if (depth === 0) return j;
			}
		}
		return text.length;
	};
	while (i < text.length) {
		const open = text.indexOf("{", i);
		if (open < 0) break;
		const prelude = text.slice(i, open).trim();
		const close = block(open);
		const inner = text.slice(open + 1, close);
		if (prelude.startsWith("@")) {
			for (const rule of cssRules(inner))
				rules.push({ at: prelude, selector: rule.selector, body: rule.body });
		} else {
			rules.push({ at: null, selector: prelude, body: inner.trim() });
		}
		i = close + 1;
	}
	return rules;
}

/** The selectors of a rule, split on top-level commas. */
export function selectorsOf(rule: CssRule): string[] {
	const out: string[] = [];
	let depth = 0;
	let current = "";
	for (const ch of rule.selector) {
		if (ch === "(") depth++;
		if (ch === ")") depth--;
		if (ch === "," && depth === 0) {
			out.push(current.trim());
			current = "";
		} else current += ch;
	}
	if (current.trim() !== "") out.push(current.trim());
	return out;
}
