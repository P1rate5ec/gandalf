import type {
	AppointmentRow,
	CallListRow,
	CallPage,
	LeadRow,
	NegotiationEventRow,
	Overview,
	ProductListRow,
	ProductRequestRow,
	TaskRow,
} from "../../services/inspection.js";
import { type Formatter, maskPhone } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { badge, flags, page, statusBadge, table } from "./layout.js";

const text = (value: string | null): string => value ?? "-";

function callRows(rows: readonly CallListRow[], fmt: Formatter): SafeHtml[] {
	return rows.map(
		(c) => html`<tr>
<td><a href="/calls/${c.id}">${fmt.time(c.started_at)}</a></td>
<td class="mono">${maskPhone(c.from_e164)}</td>
<td>${text(c.end_reason)}</td>
<td>${c.urgent ? badge("urgent", "urgent") : "no"}</td>
<td>${flags(c)}</td>
<td class="num">${c.turn_count}</td>
</tr>`,
	);
}

const CALL_HEADERS = [
	"Started",
	"From",
	"End reason",
	"Urgent",
	"Flags",
	{ label: "Turns", num: true as const },
] as const;

export function overviewPage(data: Overview, fmt: Formatter): SafeHtml {
	const stats = data.open_tasks_by_kind.map(
		(k) =>
			html`<li class="stat${k.kind === "urgent" ? " is-urgent" : ""}"><b>${k.count}</b><span>${k.kind.replaceAll("_", " ")}</span></li>`,
	);
	return page({
		title: "Overview",
		active: "/",
		fmt,
		body: html`<h1>Overview</h1>
<h2>Open tasks by kind</h2>
${stats.length === 0 ? html`<p class="lede">No open tasks.</p>` : html`<ul class="stats">${stats}</ul>`}
<h2>Urgent calls</h2>
${table("Urgent calls", CALL_HEADERS, callRows(data.urgent_calls, fmt), "No urgent calls.")}
<h2>Recent calls</h2>
${table("Recent calls", CALL_HEADERS, callRows(data.recent_calls, fmt), "No calls yet.")}`,
	});
}

export function callsPage(data: CallPage, fmt: Formatter): SafeHtml {
	const next =
		data.next_before === null
			? ""
			: html`<p class="pager"><a href="/calls?before=${encodeURIComponent(data.next_before.toISOString())}" rel="next">Older calls</a></p>`;
	return page({
		title: "Calls",
		active: "/calls",
		fmt,
		body: html`<h1>Calls</h1>
<p class="lede">Newest first. Numbers are masked here; open a call for the full record.</p>
${table("Calls", CALL_HEADERS, callRows(data.rows, fmt), "No calls yet.")}
${next}`,
	});
}

export function leadsPage(rows: readonly LeadRow[], fmt: Formatter): SafeHtml {
	return page({
		title: "Leads",
		active: "/leads",
		fmt,
		body: html`<h1>Leads</h1>
${table(
	"Leads",
	[
		"Created",
		"Kind",
		"Status",
		"Contact",
		"Job",
		"Location",
		"Timing",
		"Budget",
		"Details",
		"Flags",
	],
	rows.map(
		(l) => html`<tr>
<td>${fmt.time(l.created_at)}</td>
<td>${l.kind}</td>
<td>${statusBadge(l.status)}</td>
<td>${text(l.contact_name)}</td>
<td>${text(l.job_type)}</td>
<td>${text(l.location_text)}</td>
<td>${text(l.timing_text)}</td>
<td>${text(l.budget_text)}</td>
<td>${text(l.details)}</td>
<td>${l.is_verified ? badge("verified", "done") : badge("unverified")}${flags(l)}</td>
</tr>`,
	),
	"No leads yet.",
)}`,
	});
}

export function appointmentsPage(
	rows: readonly AppointmentRow[],
	fmt: Formatter,
): SafeHtml {
	const note = fmt.timezoneConfigured
		? html`<p class="lede">Times are in ${fmt.timezone}. Upcoming first.</p>`
		: html`<p class="note">Business timezone not configured: times are shown in UTC.</p>`;
	return page({
		title: "Appointments",
		active: "/appointments",
		fmt,
		body: html`<h1>Appointments</h1>
${note}
${table(
	"Appointments",
	["Starts", "Ends", "Status", "Contact", "Resource", "Purpose", "Flags"],
	rows.map(
		(a) => html`<tr>
<td>${fmt.time(a.starts_at)}</td>
<td>${fmt.time(a.ends_at)}</td>
<td>${statusBadge(a.status)}</td>
<td>${text(a.contact_name)}</td>
<td>${a.resource_id}</td>
<td>${text(a.purpose)}</td>
<td>${flags(a)}</td>
</tr>`,
	),
	"No appointments yet.",
)}`,
	});
}

export function tasksPage(rows: readonly TaskRow[], fmt: Formatter): SafeHtml {
	return page({
		title: "Tasks",
		active: "/tasks",
		fmt,
		body: html`<h1>Tasks</h1>
<p class="lede">Open work first, urgent on top.</p>
${table(
	"Tasks",
	[
		"Created",
		"Kind",
		"Status",
		{ label: "Priority", num: true },
		"Title",
		"Body",
		"Flags",
	],
	rows.map(
		(t) => html`<tr>
<td>${fmt.time(t.created_at)}</td>
<td>${t.kind === "urgent" ? badge("urgent", "urgent") : t.kind.replaceAll("_", " ")}</td>
<td>${statusBadge(t.status)}</td>
<td class="num">${t.priority}</td>
<td>${t.call_id === null ? t.title : html`<a href="/calls/${t.call_id}">${t.title}</a>`}</td>
<td>${text(t.body)}</td>
<td>${flags(t)}</td>
</tr>`,
	),
	"No tasks yet.",
)}`,
	});
}

export function productsPage(
	rows: readonly ProductListRow[],
	fmt: Formatter,
): SafeHtml {
	return page({
		title: "Products",
		active: "/products",
		fmt,
		body: html`<h1>Products</h1>
${table(
	"Products",
	[
		"SKU",
		"Name",
		{ label: "List price", num: true },
		{ label: "On hand", num: true },
		"Active",
		"Flags",
	],
	rows.map(
		(p) => html`<tr>
<td class="mono">${p.sku}</td>
<td>${p.name}</td>
<td class="num">${fmt.money(p.list_price_cents, p.currency)}</td>
<td class="num">${p.quantity_on_hand === null ? "unknown" : p.quantity_on_hand}</td>
<td>${p.is_active ? "yes" : badge("inactive")}</td>
<td>${flags(p)}</td>
</tr>`,
	),
	"No products yet.",
)}`,
	});
}

export function offersPage(
	data: {
		requests: readonly ProductRequestRow[];
		events: readonly NegotiationEventRow[];
	},
	fmt: Formatter,
): SafeHtml {
	const policy = (v: number | null) => (v === null ? "none" : `v${v}`);
	return page({
		title: "Offers",
		active: "/offers",
		fmt,
		body: html`<h1>Offers</h1>
<h2>Product requests</h2>
${table(
	"Product requests",
	[
		"Created",
		"Kind",
		"Status",
		"Product",
		{ label: "Qty", num: true },
		{ label: "Unit price", num: true },
		"Policy",
		"Flags",
	],
	data.requests.map(
		(r) => html`<tr>
<td>${fmt.time(r.created_at)}</td>
<td>${r.kind.replaceAll("_", " ")}</td>
<td>${statusBadge(r.status)}</td>
<td>${r.product_name} <span class="mono">${r.sku}</span></td>
<td class="num">${r.quantity}</td>
<td class="num">${fmt.money(r.unit_price_cents, r.currency)}</td>
<td>${policy(r.policy_version)}</td>
<td>${flags(r)}</td>
</tr>`,
	),
	"No product requests yet.",
)}
<h2>Negotiation events</h2>
${table(
	"Negotiation events",
	[
		"At",
		"Decision",
		"Product",
		{ label: "Qty", num: true },
		{ label: "Offered unit price", num: true },
		"Policy version",
	],
	data.events.map(
		(e) => html`<tr>
<td>${fmt.time(e.created_at)}</td>
<td>${e.decision}</td>
<td>${e.product_name} <span class="mono">${e.sku}</span></td>
<td class="num">${e.quantity}</td>
<td class="num">${fmt.money(e.offered_unit_price_cents, e.currency)}</td>
<td>${policy(e.policy_version)}</td>
</tr>`,
	),
	"No negotiation events yet.",
)}`,
	});
}
