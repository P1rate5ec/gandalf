import type { SiteFacts } from "./facts.js";
import { phoneWords } from "./facts.js";
import { html, raw, type SafeHtml } from "./html.js";

export interface Shell {
	readonly facts: SiteFacts;
	/** Whether the chat and the products exist to be linked to. */
	readonly chat: boolean;
	readonly products: boolean;
	/** A site that is not on its public address is kept out of search engines. */
	readonly indexable: boolean;
}

export interface PageParts {
	readonly title: string;
	readonly path: string;
	readonly body: SafeHtml;
	/** Pages about one visitor's own request are never indexed. */
	readonly personal?: boolean;
	/** The chat's own page has it in the page, so no button floats over it. */
	readonly no_chat_button?: boolean;
}

function nav(shell: Shell): { href: string; label: string }[] {
	const { facts } = shell;
	const areaPage =
		facts.areas.length > 0 ||
		facts.hours.length > 0 ||
		facts.topics.has("service_area") ||
		facts.topics.has("hours");
	const servicesPage =
		facts.services.length > 0 || facts.topics.has("services");
	return [
		...(servicesPage ? [{ href: "/services", label: "Services" }] : []),
		...(areaPage ? [{ href: "/area", label: "Area and hours" }] : []),
		...(shell.products ? [{ href: "/products", label: "Products" }] : []),
		{ href: "/estimate", label: "Request an estimate" },
		{ href: "/book", label: "Book a visit" },
		{ href: "/contact", label: "Contact" },
	];
}

/** "Birchline Builders", or a name-free fallback: nothing about the business is made up. */
export const nameOf = (facts: SiteFacts): string => facts.name ?? "Home";

export function contactLines(facts: SiteFacts): SafeHtml[] {
	return [
		...(facts.phone === undefined
			? []
			: [html`<a href="tel:${facts.phone}">${phoneWords(facts.phone)}</a>`]),
		...(facts.email === undefined
			? []
			: [html`<a href="mailto:${facts.email}">${facts.email}</a>`]),
		...(facts.address === undefined ? [] : [html`${facts.address}`]),
	];
}

export function page(shell: Shell, parts: PageParts): SafeHtml {
	const { facts } = shell;
	const name = nameOf(facts);
	const title =
		facts.name === undefined || parts.path === "/"
			? parts.title
			: `${parts.title} - ${facts.name}`;
	const hidden = parts.personal === true || !shell.indexable;
	const lines = contactLines(facts);
	return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${hidden ? raw('<meta name="robots" content="noindex, nofollow">') : ""}
<meta name="color-scheme" content="light dark">
<title>${title}</title>
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/site.css">
${shell.chat ? raw('<script src="/chat.js" defer></script>') : ""}
</head>
<body>
<a class="skip" href="#main">Skip to the page</a>
<header class="top"><div class="wrap">
<a class="mark" href="/"${parts.path === "/" ? raw(' aria-current="page"') : ""}>${name}</a>
<nav aria-label="Main"><ul>${nav(shell).map(
		(item) =>
			html`<li><a href="${item.href}"${parts.path === item.href ? raw(' aria-current="page"') : ""}>${item.label}</a></li>`,
	)}</ul></nav>
</div></header>
<main id="main" class="wrap">
${parts.body}
</main>
<footer class="title-block"><div class="wrap">
<div><p><b>${name}</b></p>${facts.legal_name !== undefined && facts.legal_name !== facts.name ? html`<p class="muted">${facts.legal_name}</p>` : ""}</div>
<div>${lines.length === 0 ? html`<p><a href="/contact">Contact</a></p>` : lines.map((line) => html`<p>${line}</p>`)}</div>
<div><p><a href="/visit">Move or cancel a visit</a></p><p><a href="/privacy">Privacy</a></p></div>
</div></footer>
${shell.chat && parts.no_chat_button !== true ? html`<a class="chat-open" href="/chat">Ask a question</a>` : ""}
</body>
</html>
`;
}
