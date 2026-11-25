import type { Formatter } from "./format.js";
import { html, raw, type SafeHtml } from "./html.js";
import { type IconName, icon } from "./icons.js";
import { STYLESHEET } from "./styles/index.js";

interface NavItem {
	readonly href: string;
	readonly label: string;
	readonly icon: IconName;
}

const NAV: readonly { label: string; items: readonly NavItem[] }[] = [
	{
		label: "Activity",
		items: [
			{ href: "/", label: "Overview", icon: "overview" },
			{ href: "/calls", label: "Calls", icon: "calls" },
			{ href: "/contacts", label: "Contacts", icon: "contacts" },
		],
	},
	{
		label: "Pipeline",
		items: [
			{ href: "/leads", label: "Leads", icon: "leads" },
			{ href: "/appointments", label: "Appointments", icon: "appointments" },
			{ href: "/tasks", label: "Tasks", icon: "tasks" },
		],
	},
	{
		label: "Commerce",
		items: [
			{ href: "/products", label: "Products", icon: "products" },
			{ href: "/offers", label: "Offers", icon: "offers" },
			{ href: "/desk", label: "Desk", icon: "tasks" },
		],
	},
	{
		label: "Resale",
		items: [
			{ href: "/resale", label: "Resale desk", icon: "offers" },
			{ href: "/resale/stock", label: "Stock", icon: "products" },
			{ href: "/resale/inquiries", label: "Inquiries", icon: "contacts" },
			{ href: "/resale/buying", label: "Buying", icon: "leads" },
			{ href: "/resale/sales", label: "Sales", icon: "tasks" },
		],
	},
	{
		label: "Follow-ups",
		items: [
			{ href: "/functions", label: "Functions", icon: "overview" },
			{ href: "/follow-ups", label: "Follow-ups", icon: "calls" },
		],
	},
	{
		label: "Owner",
		items: [
			{ href: "/assistant", label: "Assistant", icon: "compass" },
			{ href: "/unanswered", label: "Unanswered", icon: "alert" },
		],
	},
	{
		label: "Office",
		items: [
			{ href: "/money", label: "Money", icon: "overview" },
			{ href: "/estimates", label: "Estimates", icon: "offers" },
			{ href: "/jobs", label: "Jobs", icon: "appointments" },
			{ href: "/invoices", label: "Invoices", icon: "products" },
			{ href: "/suppliers", label: "Suppliers", icon: "contacts" },
			{ href: "/price-book", label: "Price book", icon: "products" },
		],
	},
];

const ALL_ITEMS = NAV.flatMap((group) => group.items);

/**
 * The nav item for `active` is marked `aria-current="page"` on its own list page and
 * `aria-current="true"` on a detail page inside that section (a call, a contact).
 */
function navItem(item: NavItem, active: string, detail: boolean): SafeHtml {
	const current =
		item.href !== active
			? ""
			: detail
				? raw(' aria-current="true"')
				: raw(' aria-current="page"');
	return html`<li><a href="${item.href}" class="nav-item"${current}>${icon(item.icon)}<span>${item.label}</span></a></li>`;
}

function crumbs(title: string, active: string, detail: boolean): SafeHtml {
	const section = ALL_ITEMS.find((i) => i.href === active);
	const middle =
		detail && section !== undefined
			? html`<a href="${section.href}">${section.label}</a><span class="crumb-sep" aria-hidden="true">/</span>`
			: "";
	return html`<p class="crumbs"><span class="crumb-root">Inspection</span><span class="crumb-sep" aria-hidden="true">/</span>${middle}<span class="crumb-here">${title}</span></p>`;
}

export function page(options: {
	title: string;
	active: string;
	fmt: Formatter;
	body: SafeHtml;
	/** A record page inside the `active` section (not the section's own list). */
	detail?: boolean;
	/** The page has owner actions on it, so it does not call itself read-only. */
	writes?: boolean;
}): SafeHtml {
	const { title, active, fmt, body } = options;
	const detail = options.detail === true;
	const writes = options.writes === true;
	return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="dark">
<title>${title} - inspection</title>
<style>${raw(STYLESHEET)}</style>
</head>
<body>
<a href="#main" class="skip">Skip to content</a>
<div class="shell">
<header class="rail">
<p class="brand"><span class="brand-mark" aria-hidden="true"></span><span class="brand-text"><span class="brand-word">Nick AI OS</span><span class="brand-sub">Inspection${writes ? "" : " · read-only"}</span></span></p>
<nav class="nav" aria-label="Main navigation">${NAV.map(
		(group) =>
			html`<div class="nav-group"><p class="nav-label">${group.label}</p><ul>${group.items.map((item) => navItem(item, active, detail))}</ul></div>`,
	)}</nav>
<p class="rail-foot">${icon("lock", 14)}<span>${writes ? "Owner actions · nothing here is sent" : "GET only · nothing here writes"}</span></p>
</header>
<div class="column">
<div class="topbar">
${crumbs(title, active, detail)}
<p class="topbar-meta"><span class="pill pill-neutral">${writes ? "owner actions" : "read-only"}</span><span class="tz">${icon("clock", 14)}<span>${fmt.timezone}</span></span></p>
</div>
<main id="main" class="stage">
${body}
</main>
<footer class="site-footer"><p>Internal tool. Times shown in ${fmt.timezone}${fmt.timezoneConfigured ? "" : " (business timezone not configured)"}.</p></footer>
</div>
</div>
</body>
</html>
`;
}
