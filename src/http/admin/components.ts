import {
	ownerLabel,
	ownerWords,
	sentenceCase,
} from "../../domain/design/owner_words.js";
import { html, type SafeHtml } from "./html.js";
import { icon } from "./icons.js";
import { type Tone, toneOf } from "./tone.js";

/*
 * Building blocks shared by every page. Every dynamic value goes through `html`; `raw`
 * is used only for constant markup written in this file.
 */

export const text = (value: string | null | undefined): string => value ?? "-";

/** A stored value in the owner's words; the value itself is unchanged. */
export const words = ownerWords;

/** The same where it stands alone (a value, a link, a pill): in sentence case. */
export const label = ownerLabel;

/** A person's own words, or a record's, as stored. Never the page's own text. */
export function said(stored: string | null | undefined): SafeHtml {
	if (stored === null || stored === undefined || stored === "") return html`-`;
	return html`<span class="said">${stored}</span>`;
}

/** What the owner does not need every day, shut until it is opened. */
export function details(summary: string, content: SafeHtml): SafeHtml {
	return html`<details class="more"><summary>${summary}</summary><div class="more-body">${content}</div></details>`;
}

/** Links that act on the page: the first is the page's main step when it is filled. */
export function links(
	...items: readonly (readonly [
		href: string,
		label: string,
		look?: "primary" | "ghost",
	])[]
): SafeHtml {
	return html`<p class="page-links">${items.map(
		([href, shown, look]) =>
			html`<a href="${href}" class="btn${look === "primary" ? " btn-primary" : ""}">${shown}</a>`,
	)}</p>`;
}

type PillTone = Tone | "flag";

/** A status label. It always carries its own text; colour only repeats what it says. */
export function pill(
	shown: string,
	tone: PillTone = "neutral",
	extra = "",
): SafeHtml {
	return html`<span class="pill pill-${tone}${extra}">${shown}</span>`;
}

export function statusPill(status: string): SafeHtml {
	return pill(label(status), toneOf(status));
}

export function verifiedPill(field: string, verified: boolean): SafeHtml {
	return verified
		? pill(`${sentenceCase(field)} verified`, "mint", " pill-check")
		: pill(`${sentenceCase(field)} unverified`, "neutral");
}

export function flags(row: {
	is_seeded?: boolean;
	is_simulated?: boolean;
}): SafeHtml {
	return html`${row.is_seeded ? pill(label("seeded"), "flag") : ""}${row.is_simulated ? pill("Simulated", "flag") : ""}`;
}

/**
 * Column types. Each sizes its column by what it holds (styles/data.ts): a time, id,
 * phone, money, code or pill never wraps; free text sits in a clamped box so an ordinary
 * word never breaks and only a single word longer than the box does.
 */
type ColKind =
	| "time"
	| "id"
	| "contact"
	| "status"
	| "label"
	| "name"
	| "text"
	| "wide"
	| "num"
	| "flags"
	| "code";

export interface Column {
	readonly label: string;
	readonly kind: ColKind;
}

export const col = (label: string, kind: ColKind): Column => ({ label, kind });

/** The classes a cell of each type carries beside `c-<kind>`. */
const CELL_CLASS: Record<ColKind, string> = {
	time: "when",
	id: "mono copy",
	contact: "mono",
	status: "status",
	label: "",
	name: "strong",
	text: "",
	wide: "",
	num: "num",
	flags: "flags",
	code: "mono",
};

/** Free text is wrapped in the clamped box; tokens and pills are not. */
const PROSE: ReadonlySet<ColKind> = new Set(["label", "name", "text", "wide"]);

type Content = SafeHtml | string | number;

type Cell = Content;

export interface Row {
	readonly cells: readonly Cell[];
	/** Extra row classes (is-urgent, is-deleted). */
	readonly cls?: string;
}

/** Two lines in one cell: the main value, and a related one muted beneath. */
export function stack(main: Content, sub: Content): SafeHtml {
	if (main === "-" && sub === "-") return html`<span class="cell-sub">-</span>`;
	return html`<span class="cell-main">${main}</span><span class="cell-sub">${sub}</span>`;
}

/** A merged header ("Job · Location") reads on two lines, like the cells beneath it. */
function headerCell(c: Column): SafeHtml {
	const extra = c.kind === "num" ? " num" : c.kind === "time" ? " when" : "";
	// A column of buttons or links has no visible heading; a screen reader still gets a name.
	if (c.label === "")
		return html`<th scope="col" role="columnheader" class="c-${c.kind}${extra}"><span class="th-hidden">Actions</span></th>`;
	const [first = "", ...rest] = c.label.split(" · ");
	return html`<th scope="col" role="columnheader" class="c-${c.kind}${extra}">${first}${rest.map((part) => html`<span class="th-dot"> · </span><span class="th-sub">${part}</span>`)}</th>`;
}

function bodyCell(c: Column, cell: Cell): SafeHtml {
	const cls = `c-${c.kind}${CELL_CLASS[c.kind] === "" ? "" : ` ${CELL_CLASS[c.kind]}`}`;
	const content = PROSE.has(c.kind)
		? html`<span class="cell-text">${cell}</span>`
		: cell;
	return html`<td role="cell" data-label="${c.label}" class="${cls}">${content}</td>`;
}

/**
 * A data table in a card, or the designed empty state when there are no rows.
 * The roles are written out so the semantics survive the phone-width card layout.
 */
export function table(
	caption: string,
	columns: readonly Column[],
	rows: readonly Row[],
	emptyText = "Nothing here yet.",
): SafeHtml {
	if (rows.length === 0) return emptyState(caption, emptyText);
	const body = rows.map(
		(r) =>
			html`<tr role="row"${r.cls === undefined || r.cls === "" ? "" : html` class="${r.cls}"`}>${columns.map((c, i) => bodyCell(c, r.cells[i] ?? "-"))}</tr>`,
	);
	return html`<div class="panel table-panel"><div class="scroll" tabindex="0" role="region" aria-label="${caption}"><table role="table">
<caption>${caption}<span class="count">${rows.length}</span></caption>
<thead role="rowgroup"><tr role="row">${columns.map(headerCell)}</tr></thead>
<tbody role="rowgroup">${body}</tbody>
</table></div></div>`;
}

export function emptyState(caption: string, emptyText: string): SafeHtml {
	return html`<div class="panel empty"><p class="empty-title">${caption}</p><p class="empty-text">${emptyText}</p></div>`;
}

export function pagehead(options: {
	title: SafeHtml | string;
	tags?: SafeHtml;
	lede?: SafeHtml | string;
}): SafeHtml {
	return html`<div class="pagehead">
<h1>${options.title}</h1>
${options.tags === undefined || options.tags.value === "" ? "" : html`<p class="pagehead-tags">${options.tags}</p>`}
${options.lede === undefined ? "" : html`<p class="lede">${options.lede}</p>`}
</div>`;
}

/** A titled section of a page. */
export function block(
	title: SafeHtml | string,
	content: SafeHtml,
	hint?: SafeHtml | string,
): SafeHtml {
	return html`<section class="block"><div class="block-head"><h2>${title}</h2>${hint === undefined ? "" : html`<p class="hint">${hint}</p>`}</div>
${content}
</section>`;
}

export function note(
	message: SafeHtml | string,
	tone: "copper" | "neutral" = "copper",
): SafeHtml {
	return html`<p class="note note-${tone}">${icon(tone === "copper" ? "alert" : "info")}<span>${message}</span></p>`;
}

export const CHEVRON: SafeHtml = html`<span class="chev">${icon("chevron", 14)}</span>`;

/** A box to type in, or a choice: what it is called, above it, never only inside it. */
export type Field = readonly [
	name: string,
	called: string,
	value?: string | undefined,
	/** The answers there are: a name of the program's, or a pair of the value and how it reads. */
	options?:
		| readonly (string | readonly [value: string, shown: string])[]
		| undefined,
	/** What an answer looks like, in the empty box. */
	example?: string,
];

export function field([
	name,
	called,
	value,
	options,
	example,
]: Field): SafeHtml {
	const box =
		options === undefined
			? html`<input type="text" name="${name}"${example === undefined ? "" : html` placeholder="${example}"`} autocomplete="off" value="${value ?? ""}">`
			: html`<select name="${name}">${value === undefined ? html`<option value="">Choose</option>` : ""}${options.map(
					(option) => {
						const [at, shown] =
							typeof option === "string" ? [option, label(option)] : option;
						return at === value
							? html`<option value="${at}" selected>${shown}</option>`
							: html`<option value="${at}">${shown}</option>`;
					},
				)}</select>`;
	return html`<label class="field"><span>${sentenceCase(called)}</span>${box}</label>`;
}
