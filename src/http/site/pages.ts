import type { BusinessConfig } from "../../config/business.js";
import type { SiteProduct } from "../../services/website/products.js";
import type { SiteFacts, Topic } from "./facts.js";
import { html, raw, type SafeHtml } from "./html.js";
import { contactLines, nameOf, page, type Shell } from "./layout.js";

/** Decoration only: a framed wall with its dimensions. It states nothing about the business. */
const FRAME =
	raw(`<svg class="frame" viewBox="0 0 420 300" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" focusable="false">
<path d="M40 60h340v12H40zM40 72h340v8H40zM40 232h340v12H40z"/>
<path d="M40 80h12v152H40zM96 80h12v152H96zM152 80h12v152h-12zM256 80h12v152h-12zM312 80h12v152h-12zM368 80h12v152h-12z"/>
<path d="M164 104h92v14h-92zM164 168h92v10h-92z"/><path class="thin" d="M178 178v54M210 178v54M242 178v54M178 80v24M210 80v24M242 80v24" />
<path class="dim" stroke-width="1.5" d="M40 272h340M40 264v16M380 264v16M164 264v16M256 264v16M14 60v184M6 60h16M6 244h16"/>
<path class="thin" stroke-width="1" d="M0 244h420"/>
</svg>`);

/** Shown on their own pages; every other topic is a line under "Good to know". */
const OWN_PAGE = new Set(["services", "service_area", "hours"]);

function heading(words: string, id: string): SafeHtml {
	return html`<div class="dimension"><h2 id="${id}">${words}</h2></div>`;
}

function servicesList(facts: SiteFacts): SafeHtml {
	if (facts.services.length === 0) return html``;
	return html`<ul class="rows">${facts.services.map(
		(s) =>
			html`<li><h3>${s.name}</h3>${s.summary === undefined ? "" : html`<p>${s.summary}</p>`}</li>`,
	)}</ul>`;
}

function areaList(facts: SiteFacts): SafeHtml {
	if (facts.areas.length === 0) return html``;
	return html`<ul class="areas">${facts.areas.map((a) => html`<li>${a}</li>`)}</ul>`;
}

function hoursTable(facts: SiteFacts): SafeHtml {
	if (facts.hours.length === 0) return html``;
	return html`<table><caption class="muted">Local time${facts.timezone === undefined ? "" : html` (${facts.timezone.replaceAll("_", " ")})`}</caption>
<thead><tr><th scope="col">Day</th><th scope="col">Open</th></tr></thead>
<tbody>${facts.hours.map(
		(d) =>
			html`<tr><th scope="row">${d.day}</th><td>${d.times.length === 0 ? "Closed" : d.times.join(", ")}</td></tr>`,
	)}</tbody></table>`;
}

const answerOf = (topic: Topic | undefined): SafeHtml =>
	topic === undefined ? html`` : html`<p>${topic.answer}</p>`;

function actions(shell: Shell): SafeHtml {
	return html`<p class="actions"><a class="btn" href="/estimate">Request an estimate</a><a class="btn plain" href="/book">${shell.facts.can_choose_times ? "Book a visit" : "Ask for a visit"}</a></p>`;
}

export function homePage(shell: Shell): SafeHtml {
	const { facts } = shell;
	const name = nameOf(facts);
	const services = facts.topics.get("services");
	const known = [...facts.topics.values()].filter((t) => !OWN_PAGE.has(t.id));
	return page(shell, {
		title: facts.name ?? "Request an estimate",
		path: "/",
		body: html`<div class="hero"><div>
<h1>${facts.tagline ?? (facts.name === undefined ? "Request an estimate" : name)}</h1>
${services === undefined ? "" : html`<p class="lede">${services.answer}</p>`}
${actions(shell)}
</div>${FRAME}</div>
${facts.services.length === 0 ? "" : html`<section aria-labelledby="s">${heading("Services", "s")}${servicesList(facts)}</section>`}
${facts.areas.length === 0 ? "" : html`<section aria-labelledby="a">${heading("Where we work", "a")}${areaList(facts)}</section>`}
${
	known.length === 0
		? ""
		: html`<section aria-labelledby="k">${heading("Good to know", "k")}<ul class="rows">${known.map(
				(t) => html`<li><h3>${t.label}</h3><p>${t.answer}</p></li>`,
			)}</ul></section>`
}`,
	});
}

export function servicesPage(shell: Shell): SafeHtml {
	const { facts } = shell;
	return page(shell, {
		title: "Services",
		path: "/services",
		body: html`<section><h1>Services</h1>${answerOf(facts.topics.get("services"))}</section>
${servicesList(facts)}
${facts.topics.has("materials") ? html`<section>${heading("Materials", "m")}${answerOf(facts.topics.get("materials"))}</section>` : ""}
${actions(shell)}`,
	});
}

export function areaPage(shell: Shell): SafeHtml {
	const { facts } = shell;
	const area = facts.topics.get("service_area");
	const hours = facts.topics.get("hours");
	const hasArea = area !== undefined || facts.areas.length > 0;
	const hasHours = hours !== undefined || facts.hours.length > 0;
	return page(shell, {
		title: "Area and hours",
		path: "/area",
		body: html`<section><h1>Area and hours</h1></section>
${hasArea ? html`<section>${heading("Where we work", "a")}${answerOf(area)}${areaList(facts)}</section>` : ""}
${hasHours ? html`<section>${heading("Hours", "h")}${answerOf(hours)}${hoursTable(facts)}</section>` : ""}`,
	});
}

const STOCK = {
	in: "In stock",
	out: "Out of stock",
	unknown: "Ask us",
} as const;

export function productsPage(
	shell: Shell,
	products: readonly SiteProduct[],
	config: BusinessConfig,
): SafeHtml {
	const groups = new Map<string, SiteProduct[]>();
	for (const p of products) {
		const key = p.category ?? "";
		groups.set(key, [...(groups.get(key) ?? []), p]);
	}
	const { mode } = config.pricing.tax;
	const tax =
		mode === "added"
			? "Tax is added to these prices."
			: mode === "included"
				? "Tax is included in these prices."
				: undefined;
	return page(shell, {
		title: "Products for sale",
		path: "/products",
		body: html`<section><h1>Products for sale</h1>
${products.some((p) => p.price !== null) ? html`<p>${tax === undefined ? "" : `${tax} `}${config.pricing.quote_confirmation_line}</p>` : ""}</section>
${[...groups].map(
	([category, items]) => html`<section>
<div class="scroll"><table>${category === "" ? "" : html`<caption>${category.charAt(0).toUpperCase() + category.slice(1)}</caption>`}
<thead><tr><th scope="col">Product</th><th scope="col">Stock</th><th scope="col" class="num">Price each</th></tr></thead>
<tbody>${items.map(
		(p) =>
			html`<tr><th scope="row">${p.name}${p.description === null ? "" : html`<span class="hint">${p.description}</span>`}</th><td>${STOCK[p.stock]}</td><td class="num">${p.price ?? "Ask for a price"}</td></tr>`,
	)}</tbody></table></div></section>`,
)}
${["delivery", "pickup"].flatMap((id) => {
	const topic = shell.facts.topics.get(id);
	return topic === undefined
		? []
		: [
				html`<section>${heading(topic.label, id)}<p>${topic.answer}</p></section>`,
			];
})}`,
	});
}

export function contactPage(shell: Shell): SafeHtml {
	const { facts } = shell;
	const lines = contactLines(facts);
	return page(shell, {
		title: "Contact",
		path: "/contact",
		body: html`<section><h1>Contact</h1>
${lines.length === 0 ? html`<p class="lede">Send us a request and the team will get back to you.</p>` : lines.map((line) => html`<p class="lede">${line}</p>`)}
${actions(shell)}</section>
<section>${heading("Already have a visit booked?", "v")}<p><a href="/visit">Move or cancel it with your visit number</a>.</p></section>
${shell.chat ? html`<section>${heading("Ask a question", "q")}<p><a href="/chat">Chat with our automated assistant</a>. It can answer questions, take a request and book a visit.</p></section>` : ""}`,
	});
}

/** What the software really does with what a visitor sends, in numbers from the configuration. */
export function privacyPage(shell: Shell, config: BusinessConfig): SafeHtml {
	const { transcript_days, record_days } = config.retention;
	const lines = contactLines(shell.facts);
	return page(shell, {
		title: "Privacy",
		path: "/privacy",
		body: html`<section><h1>Privacy</h1>
<p>This page says what this website keeps and why. It uses no advertising, no analytics and nothing from another company's servers.</p></section>
<section>${heading("What you send us", "w")}
<ul class="rows">
<li><h3>Estimate and visit forms</h3><p>Your name, how to reach you, the address and what you tell us about the work. We use them to answer you and to do the work.</p></li>
<li><h3>Photos</h3><p>Only people who work on your request see them. Location and camera details inside the file are removed before it is kept. A photo is never shown on this website.</p></li>
${shell.chat ? html`<li><h3>Chat</h3><p>An automated assistant answers the chat. What you and it write is kept as a transcript. Please do not write card numbers; they are removed if you do.</p></li>` : ""}
<li><h3>Cookie</h3><p>One cookie, set only when you open a form${shell.chat ? " or the chat" : ""}. It ties your form to your browser and ends within a day.</p></li>
</ul></section>
<section>${heading("How long we keep it", "k")}
<p>${`When our clean-up runs, transcripts of ${shell.chat ? "calls and chats" : "calls"} older than ${transcript_days} days are blanked, and closed requests not touched for ${record_days} days are blanked.`} Requests that are still open are kept until they are closed.</p></section>
<section>${heading("Your choices", "y")}
<p>You can ask us what we hold about you, to correct it, or to erase it.${lines.length === 0 ? html` Send your request through the <a href="/estimate">form</a>.` : " Reach us here:"}</p>
${lines.map((line) => html`<p>${line}</p>`)}</section>`,
	});
}

export function messagePage(
	shell: Shell,
	title: string,
	words: string,
): SafeHtml {
	const lines = contactLines(shell.facts);
	return page(shell, {
		title,
		path: "",
		personal: true,
		body: html`<section><h1>${title}</h1><p class="lede">${words}</p>
${lines.length === 0 ? "" : html`<p>You can also reach us here:</p>${lines.map((line) => html`<p>${line}</p>`)}`}
<p class="actions"><a class="btn" href="/">Back to the start</a></p></section>`,
	});
}
