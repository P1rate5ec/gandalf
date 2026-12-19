import { leadSourceWords } from "../../domain/lead/source.js";
import type {
	AppointmentRow,
	LeadRow,
	NegotiationEventRow,
	ProductListRow,
	ProductRequestRow,
	TaskRow,
} from "../../services/inspection.js";
import {
	block,
	col,
	details,
	flags,
	label,
	note,
	pagehead,
	pill,
	said,
	stack,
	statusPill,
	table,
	text,
} from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";

/*
 * The list pages. Wide tables merge related columns into two-line cells (the main value,
 * a related one muted beneath); every header label and every value stays present.
 */

export function leadsPage(rows: readonly LeadRow[], fmt: Formatter): SafeHtml {
	return page({
		title: "Leads",
		active: "/leads",
		fmt,
		body: html`${pagehead({
			title: "Leads",
			lede: "Work people asked for, newest first.",
		})}
${table(
	"Leads",
	[
		col("Created", "time"),
		col("Status · Marked", "status"),
		col("Contact · Kind", "name"),
		col("Source", "label"),
		col("Job · Location", "label"),
		col("Timing · Budget", "text"),
		col("Details", "wide"),
	],
	rows.map((l) => ({
		cells: [
			fmt.time(l.created_at),
			html`${statusPill(l.status)}${l.is_verified ? pill("Verified", "mint", " pill-check") : pill("Unverified")}${flags(l)}`,
			stack(
				l.contact_id === null
					? text(l.contact_name)
					: html`<a href="/contacts/${l.contact_id}">${l.contact_name === null || l.contact_name === "" ? "Name not on file" : text(l.contact_name)}</a>`,
				label(l.kind),
			),
			text(leadSourceWords(l.source)),
			stack(said(l.job_type), said(l.location_text)),
			stack(said(l.timing_text), said(l.budget_text)),
			said(l.details),
		],
	})),
	"No leads yet.",
)}`,
	});
}

export function appointmentsPage(
	rows: readonly AppointmentRow[],
	fmt: Formatter,
): SafeHtml {
	const tz = fmt.timezoneConfigured
		? html`<p class="lede">Times are in ${fmt.timezone}. Upcoming first.</p>`
		: note("Time zone not set: times are in UTC.");
	return page({
		title: "Appointments",
		active: "/appointments",
		fmt,
		body: html`<div class="pagehead">
<h1>Appointments</h1>
${tz}
</div>
${table(
	"Appointments",
	[
		col("Starts · Ends", "time"),
		col("Status", "status"),
		col("Contact · Calendar", "name"),
		col("Purpose", "wide"),
		col("Marked", "flags"),
	],
	rows.map((a) => ({
		cells: [
			stack(fmt.time(a.starts_at), fmt.time(a.ends_at)),
			statusPill(a.status),
			stack(
				text(a.contact_name),
				html`<span class="mono">${a.resource_id}</span>`,
			),
			said(a.purpose),
			flags(a),
		],
	})),
	"No appointments yet.",
)}`,
	});
}

const isOpenUrgent = (t: TaskRow): boolean =>
	t.kind === "urgent" && (t.status === "open" || t.status === "in_progress");

export function tasksPage(rows: readonly TaskRow[], fmt: Formatter): SafeHtml {
	return page({
		title: "Tasks",
		active: "/tasks",
		fmt,
		body: html`${pagehead({
			title: "Tasks",
			lede: "Open work first, urgent on top.",
		})}
${table(
	"Tasks",
	[
		col("Created", "time"),
		col("Status · Kind", "status"),
		col("What · More", "wide"),
		col("Marked", "flags"),
	],
	rows.map((t) => ({
		cls: isOpenUrgent(t) ? "is-urgent" : "",
		cells: [
			fmt.time(t.created_at),
			html`${statusPill(t.status)}${t.kind === "urgent" ? pill("Urgent", "danger") : html`${t.priority > 0 ? pill("High priority", "copper") : ""}<span class="cell-sub">${label(t.kind)}</span>`}`,
			stack(
				html`<b>${t.call_id === null ? said(t.title) : html`<a href="/calls/${t.call_id}">${said(t.title)}</a>`}</b>`,
				said(t.body),
			),
			flags(t),
		],
	})),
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
		body: html`${pagehead({
			title: "Products",
			lede: "The catalogue the receptionist quotes from. A price or stock level that is not recorded reads Unknown.",
		})}
${table(
	"Products",
	[
		col("Product code", "code"),
		col("Name", "name"),
		col("List price", "num"),
		col("On hand", "num"),
		col("For sale", "status"),
		col("Marked", "flags"),
	],
	rows.map((p) => ({
		cells: [
			p.sku,
			p.name,
			fmt.money(p.list_price_cents, p.currency),
			p.quantity_on_hand === null ? "Unknown" : p.quantity_on_hand,
			p.is_active ? "Yes" : pill("Inactive"),
			flags(p),
		],
	})),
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
	const policy = (v: number | null) => (v === null ? "None" : `v${v}`);
	return page({
		title: "Offers",
		active: "/offers",
		fmt,
		body: html`${pagehead({
			title: "Offers",
			lede: "Products people asked for.",
		})}
${block(
	"Product requests",
	table(
		"Product requests",
		[
			col("Created", "time"),
			col("Status · Kind", "status"),
			col("Product", "name"),
			col("Units · Price each", "num"),
			col("Marked", "flags"),
		],
		data.requests.map((r) => ({
			cells: [
				fmt.time(r.created_at),
				html`${statusPill(r.status)}<span class="cell-sub">${label(r.kind)}</span>`,
				html`${r.product_name} <span class="mono chip">${r.sku}</span>`,
				stack(r.quantity, fmt.money(r.unit_price_cents, r.currency)),
				flags(r),
			],
		})),
		"No product requests yet.",
	),
)}
${details(
	"Details: prices discussed",
	html`${table(
		"Prices discussed",
		[
			col("At", "time"),
			col("Decision", "status"),
			col("Product", "name"),
			col("Units · Offered for one", "num"),
			col("Rules version", "code"),
		],
		data.events.map((e) => ({
			cells: [
				fmt.exact(e.created_at),
				statusPill(e.decision),
				html`${e.product_name} <span class="mono chip">${e.sku}</span>`,
				stack(e.quantity, fmt.money(e.offered_unit_price_cents, e.currency)),
				policy(e.policy_version),
			],
		})),
		"No price was discussed yet.",
	)}${table(
		"Rules each request was made under",
		[
			col("Created", "time"),
			col("Product", "name"),
			col("Rules version", "code"),
		],
		data.requests.map((r) => ({
			cells: [
				fmt.exact(r.created_at),
				r.product_name,
				policy(r.policy_version),
			],
		})),
		"No product requests yet.",
	)}`,
)}`,
	});
}
