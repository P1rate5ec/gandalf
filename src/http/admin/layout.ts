import type { Formatter } from "./format.js";
import { html, raw, type SafeHtml } from "./html.js";
import { STYLESHEET } from "./styles.js";

const NAV: readonly { href: string; label: string }[] = [
	{ href: "/", label: "Overview" },
	{ href: "/calls", label: "Calls" },
	{ href: "/contacts", label: "Contacts" },
	{ href: "/leads", label: "Leads" },
	{ href: "/appointments", label: "Appointments" },
	{ href: "/tasks", label: "Tasks" },
	{ href: "/products", label: "Products" },
	{ href: "/offers", label: "Offers" },
];

export function page(options: {
	title: string;
	active: string;
	fmt: Formatter;
	body: SafeHtml;
}): SafeHtml {
	const { title, active, fmt, body } = options;
	return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${title} - inspection</title>
<style>${raw(STYLESHEET)}</style>
</head>
<body>
<header class="site-header"><div>
<p class="brand">Inspection<small>read-only</small></p>
<nav aria-label="Main navigation"><ul>${NAV.map(
		(item) =>
			html`<li><a href="${item.href}"${item.href === active ? raw(' aria-current="page"') : ""}>${item.label}</a></li>`,
	)}</ul></nav>
</div></header>
<main>
${body}
</main>
<footer class="site-footer"><p>Internal tool. Times shown in ${fmt.timezone}${fmt.timezoneConfigured ? "" : " (business timezone not configured)"}.</p></footer>
</body>
</html>
`;
}

export function badge(label: string, tone = ""): SafeHtml {
	return html`<span class="badge${tone ? ` badge-${tone}` : ""}">${label}</span>`;
}

const DONE_STATES = new Set([
	"done",
	"completed",
	"won",
	"fulfilled",
	"approved",
	"sent",
	"ok",
]);
const OPEN_STATES = new Set([
	"open",
	"in_progress",
	"new",
	"booked",
	"pending_owner_approval",
	"pending_approval",
]);

export function statusBadge(status: string): SafeHtml {
	if (status === "urgent") return badge(status, "urgent");
	if (DONE_STATES.has(status)) return badge(status, "done");
	if (OPEN_STATES.has(status)) return badge(status, "open");
	return badge(status);
}

export function flags(row: {
	is_seeded?: boolean;
	is_simulated?: boolean;
}): SafeHtml {
	return html`${row.is_seeded ? badge("seeded", "seeded") : ""}${row.is_simulated ? badge("simulated", "simulated") : ""}`;
}

export function table(
	caption: string,
	headers: readonly (string | { label: string; num: true })[],
	rows: readonly SafeHtml[],
	emptyText = "Nothing here yet.",
): SafeHtml {
	if (rows.length === 0) return html`<p class="lede">${emptyText}</p>`;
	return html`<div class="scroll" tabindex="0" role="region" aria-label="${caption}"><table>
<caption>${caption}</caption>
<thead><tr>${headers.map((h) =>
		typeof h === "string"
			? html`<th scope="col">${h}</th>`
			: html`<th scope="col" class="num">${h.label}</th>`,
	)}</tr></thead>
<tbody>${rows}</tbody>
</table></div>`;
}
