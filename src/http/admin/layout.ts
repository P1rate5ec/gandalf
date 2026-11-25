import { type Sending, sendingWords } from "../../domain/heartbeat/words.js";
import type { Formatter } from "./format.js";
import { html, raw, type SafeHtml } from "./html.js";
import { icon } from "./icons.js";
import { BAR, MORE_PATH, PLACES, type Place, placeOf } from "./places.js";
import { STYLESHEET } from "./styles/index.js";

/**
 * The shell of every page: the product's name, the places (a rail on a desk, a bar on a
 * phone), the tabs of the place, the page, and what is known about times and sending. No
 * script, no form and no button is part of it.
 */

type Mark = "page" | "true" | undefined;

const current = (mark: Mark): SafeHtml | string =>
	mark === undefined ? "" : raw(` aria-current="${mark}"`);

interface Where {
	readonly active: string;
	readonly place: Place | undefined;
	readonly detail: boolean;
}

/** A place of one page has no tabs, so its own link is the current page. */
function placeMark(place: Place, where: Where): Mark {
	if (where.place?.id !== place.id) return undefined;
	return place.tabs.length === 1 && !where.detail ? "page" : "true";
}

const railLink = (place: Place, where: Where): SafeHtml =>
	html`<li><a href="${place.href}"${current(placeMark(place, where))}>${icon(place.icon, 18)}<span>${place.label}</span></a></li>`;

function rail(where: Where): SafeHtml {
	const groups = [PLACES.slice(0, 6), PLACES.slice(6)];
	return html`<nav class="rail" aria-label="Places">${groups.map((group) => html`<ul>${group.map((p) => railLink(p, where))}</ul>`)}</nav>`;
}

function tabs(where: Where): SafeHtml | string {
	const { place, active, detail } = where;
	if (place === undefined || place.tabs.length < 2) return "";
	return html`<nav class="tabs" aria-label="In ${place.label}"><ul>${place.tabs.map(
		(t) =>
			html`<li><a href="${t.href}"${current(t.href !== active ? undefined : detail ? "true" : "page")}>${t.label}</a></li>`,
	)}</ul></nav>`;
}

function bar(where: Where): SafeHtml {
	const inBar = PLACES.filter((p) => BAR.includes(p.id)).sort(
		(a, b) => BAR.indexOf(a.id) - BAR.indexOf(b.id),
	);
	const more: Mark =
		where.active === MORE_PATH
			? "page"
			: where.place !== undefined && !BAR.includes(where.place.id)
				? "true"
				: undefined;
	// The rail or the tabs carry "page"; a phone shows both the bar and the tabs.
	const mark = (place: Place): Mark =>
		where.place?.id === place.id ? "true" : undefined;
	return html`<nav class="bar" aria-label="Places"><ul>${inBar.map(
		(p) =>
			html`<li><a href="${p.href}"${current(mark(p))}><span class="ico-wrap">${icon(p.icon, 20)}</span><span>${p.label}</span></a></li>`,
	)}<li><a href="${MORE_PATH}"${current(more)}><span class="ico-wrap">${icon("more", 20)}</span><span>More</span></a></li></ul></nav>`;
}

function back(where: Where): SafeHtml | string {
	const list = where.place?.tabs.find((t) => t.href === where.active);
	if (!where.detail || list === undefined) return "";
	return html`<p class="back"><a href="${list.href}">${icon("chevron", 16)}<span>${list.label}</span></a></p>`;
}

export function page(options: {
	title: string;
	active: string;
	fmt: Formatter;
	body: SafeHtml;
	/** A record page inside the `active` list (not the list itself). */
	detail?: boolean;
	/** What a page that read it knows of the sending worker; no other page claims a thing. */
	sending?: Sending;
}): SafeHtml {
	const { title, active, fmt, body } = options;
	const where: Where = {
		active,
		place: placeOf(active),
		detail: options.detail === true,
	};
	const zone = fmt.timezoneConfigured
		? `Times are in ${fmt.timezone}.`
		: "Time zone not set: times are in UTC.";
	return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="light dark">
<title>${title} - Nick AI OS</title>
<style>${raw(STYLESHEET)}</style>
</head>
<body>
<a href="#main" class="skip">Skip to content</a>
<header class="topbar"><p class="brand"><a href="/">Nick AI OS</a></p>${back(where)}</header>
<div class="shell">
${rail(where)}
<div class="column">
${tabs(where)}
<main id="main" class="stage">
${body}
</main>
<footer class="site-footer"><div><p>${zone}</p><p>${sendingWords(options.sending ?? "not_known")}</p></div></footer>
</div>
</div>
${bar(where)}
</body>
</html>
`;
}
