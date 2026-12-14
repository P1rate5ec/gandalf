/*
 * A web page read as words (D-164): its title, site name, the blocks of text a person sees (each
 * heading and paragraph, list item, table cell or address on its own), its links and its JSON-LD.
 * Pure, tolerant and linear: a page is never trusted to be well formed, scripts and styles are
 * dropped unread (except JSON-LD, parsed as data and never run), and every block's text has its
 * spaces made single so a quote can be found again in it exactly.
 */

export interface Block {
	readonly kind: "heading" | "text";
	/** 1 to 6 for a heading; 0 for text. */
	readonly level: number;
	readonly text: string;
}

export interface Link {
	readonly href: string;
	readonly text: string;
}

export interface PageWords {
	readonly title: string | undefined;
	readonly site_name: string | undefined;
	readonly blocks: readonly Block[];
	readonly links: readonly Link[];
	readonly json_ld: readonly unknown[];
}

/** Most of each that is kept from one page. */
const MAX_BLOCKS = 2000;
const MAX_LINKS = 400;
const MAX_JSON_LD = 10;
const MAX_JSON_LD_TEXT = 100_000;
const MAX_BLOCK = 2000;

const NAMED: Readonly<Record<string, string>> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	ndash: "–",
	mdash: "—",
	rsquo: "’",
	lsquo: "‘",
	rdquo: "”",
	ldquo: "“",
	hellip: "…",
	copy: "©",
	reg: "®",
	trade: "™",
	bull: "•",
	middot: "·",
	eacute: "é",
	egrave: "è",
	agrave: "à",
	ccedil: "ç",
};

/** HTML character references as characters; one that is not known stays as written. */
export function decodeEntities(text: string): string {
	return text.replace(
		/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi,
		(whole, ref: string) => {
			if (ref.startsWith("#")) {
				const code =
					ref[1] === "x" || ref[1] === "X"
						? Number.parseInt(ref.slice(2), 16)
						: Number.parseInt(ref.slice(1), 10);
				return Number.isInteger(code) &&
					code > 0 &&
					code <= 0x10ffff &&
					!(code >= 0xd800 && code <= 0xdfff)
					? String.fromCodePoint(code)
					: " ";
			}
			return NAMED[ref.toLowerCase()] ?? whole;
		},
	);
}

/** One line of words: control characters out, every run of spaces one space. */
export const squash = (text: string): string =>
	text
		.replace(
			// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is taken out
			/[\u0000-\u001f\u007f\u00a0\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff]/g,
			" ",
		)
		.replace(/\s+/g, " ")
		.trim();

const BLOCK_TAGS = new Set([
	"p",
	"div",
	"section",
	"article",
	"main",
	"header",
	"footer",
	"aside",
	"nav",
	"li",
	"ul",
	"ol",
	"dl",
	"dt",
	"dd",
	"td",
	"th",
	"tr",
	"table",
	"tbody",
	"thead",
	"address",
	"blockquote",
	"br",
	"hr",
	"form",
	"fieldset",
	"figcaption",
	"label",
	"button",
	"option",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"title",
	"body",
	"html",
]);

/** Elements whose content is never words on the page. */
const DROPPED = [
	"script",
	"style",
	"noscript",
	"template",
	"svg",
	"iframe",
	"object",
	"canvas",
	"head",
];

function attribute(attrs: string, name: string): string | undefined {
	const m = new RegExp(
		`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`,
		"i",
	).exec(attrs);
	if (m === null) return undefined;
	return decodeEntities(m[1] ?? m[2] ?? m[3] ?? "");
}

/** The page as words. `html` is already capped in size by the fetcher. */
export function readPage(html: string): PageWords {
	const json_ld: unknown[] = [];
	let site_name: string | undefined;
	let title: string | undefined;
	// Comments and CDATA go first: nothing in them is shown.
	let text = html
		.replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
		.replace(/<!\[CDATA\[[\s\S]*?(?:\]\]>|$)/g, " ");
	// JSON-LD is read as data before scripts are dropped.
	for (const m of text.matchAll(
		/<script\b([^<>]{0,4000})>([\s\S]*?)(?:<\/script\s*>|$)/gi,
	)) {
		const type = attribute(m[1] ?? "", "type")
			?.toLowerCase()
			.trim();
		if (type !== "application/ld+json" || json_ld.length >= MAX_JSON_LD)
			continue;
		const body = (m[2] ?? "").trim();
		if (body.length === 0 || body.length > MAX_JSON_LD_TEXT) continue;
		try {
			json_ld.push(JSON.parse(body) as unknown);
		} catch {
			// A page's broken JSON-LD says nothing.
		}
	}
	for (const m of text.matchAll(/<meta\b([^<>]{0,4000})>/gi)) {
		const attrs = m[1] ?? "";
		const key = (
			attribute(attrs, "property") ??
			attribute(attrs, "name") ??
			""
		).toLowerCase();
		if (key === "og:site_name" && site_name === undefined) {
			const content = squash(attribute(attrs, "content") ?? "");
			if (content !== "") site_name = content.slice(0, 200);
		}
	}
	const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(text);
	if (titleMatch !== null) {
		const words = squash(
			decodeEntities((titleMatch[1] ?? "").replace(/<[^>]*>/g, " ")),
		);
		if (words !== "") title = words.slice(0, 200);
	}
	for (const tag of DROPPED)
		text = text.replace(
			new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?(?:<\\/${tag}\\s*>|$)`, "gi"),
			" ",
		);

	const blocks: Block[] = [];
	const links: Link[] = [];
	let words = "";
	let heading = 0;
	let link: { href: string; words: string } | undefined;
	const flush = () => {
		const said = squash(decodeEntities(words)).slice(0, MAX_BLOCK);
		words = "";
		if (said === "" || blocks.length >= MAX_BLOCKS) return;
		blocks.push({
			kind: heading > 0 ? "heading" : "text",
			level: heading,
			text: said,
		});
	};
	// Each piece is bounded, so a page of broken tags is still read in time linear in its size.
	const tags =
		/<(\/?)([a-zA-Z][a-zA-Z0-9-]{0,40})([^<>]{0,4000})>|<[^<>]{0,4000}>|[^<]+|</g;
	for (const m of text.matchAll(tags)) {
		const whole = m[0];
		const name = m[2]?.toLowerCase();
		if (name === undefined) {
			if (whole.startsWith("<") && whole.length > 1 && whole !== "<") continue;
			words += whole;
			if (link !== undefined) link.words += whole;
			continue;
		}
		const closing = m[1] === "/";
		if (name === "a") {
			if (!closing) {
				const href = attribute(m[3] ?? "", "href");
				link = href === undefined ? undefined : { href, words: "" };
			} else if (link !== undefined) {
				if (links.length < MAX_LINKS)
					links.push({
						href: link.href.trim().slice(0, 2000),
						text: squash(decodeEntities(link.words)).slice(0, 200),
					});
				link = undefined;
			}
			continue;
		}
		if (!BLOCK_TAGS.has(name)) {
			// An inline element is a word boundary only where the page put a space.
			continue;
		}
		flush();
		const level = /^h([1-6])$/.exec(name);
		if (level !== null) heading = closing ? 0 : Number(level[1]);
		else if (!closing && heading > 0 && name !== "br") heading = 0;
	}
	flush();
	return { title, site_name, blocks, links, json_ld };
}

/** Every block's words, one per line: the text a quote must be found in. */
export const pageText = (page: PageWords): string =>
	page.blocks.map((block) => block.text).join("\n");
