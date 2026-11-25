import { pagehead } from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";
import { MORE_PATH, PLACES, placeOf, type Tab } from "./places.js";

/** Plain lists of links: every place (More), and what can be set up (Settings). */

const links = (tabs: readonly Tab[]): SafeHtml =>
	html`<ul>${tabs.map(
		(t) =>
			html`<li><a href="${t.href}"><b>${t.label}</b><span>${t.about}</span></a></li>`,
	)}</ul>`;

export function morePage(fmt: Formatter): SafeHtml {
	return page({
		title: "More",
		active: MORE_PATH,
		fmt,
		body: html`${pagehead({ title: "More", lede: "Every page, by place." })}
<div class="place-list">${PLACES.map(
			(place) =>
				html`<section class="panel"><h2>${place.label}</h2>${links(place.tabs)}</section>`,
		)}</div>`,
	});
}

export function settingsPage(fmt: Formatter): SafeHtml {
	const tabs = placeOf("/settings")?.tabs ?? [];
	return page({
		title: "Settings",
		active: "/settings",
		fmt,
		body: html`${pagehead({ title: "Settings", lede: "What you can set up here." })}
<div class="place-list place-list-one"><section class="panel">${links(tabs.filter((t) => t.href !== "/settings"))}</section></div>`,
	});
}
