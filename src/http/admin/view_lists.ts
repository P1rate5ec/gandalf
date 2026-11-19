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
	flags,
	note,
	pagehead,
	pill,
	stack,
	statusPill,
	table,
	text,
	words,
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
			eyebrow: "Pipeline",
			title: "Leads",
			lede: "Work the receptionist captured, newest first. Copper means a person still has to act.",
		})}
${table(
	"Leads",
	[
		col("Created", "time"),
		col("Status · Flags", "status"),
		col("Contact · Kind", "name"),
		col("Job · Location", "label"),
		col("Timing · Budget", "text"),
		col("Details", "wide"),
	],
	rows.map((l) => ({
		cells: [
			fmt.time(l.created_at),
			html`${statusPill(l.status)}${l.is_verified ? pill("verified", "mint", " pill-check") : pill("unverified")}${flags(l)}`,
			stack(text(l.contact_name), l.kind),
			stack(text(l.job_type), text(l.location_text)),
			stack(text(l.timing_text), text(l.budget_text)),
			text(l.details),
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
		: note("Business timezone not configured: times are shown in UTC.");
	return page({
		title: "Appointments",
		active: "/appointments",
		fmt,
		body: html`<div class="pagehead">
<div class="pagehead-top"><p class="eyebrow">Pipeline</p></div>
<h1>Appointments</h1>
${tz}
</div>
${table(
	"Appointments",
	[
		col("Starts · Ends", "time"),
		col("Status", "status"),
		col("Contact · Resource", "name"),
		col("Purpose", "wide"),
		col("Flags", "flags"),
	],
	rows.map((a) => ({
		cells: [
			stack(fmt.time(a.starts_at), fmt.time(a.ends_at)),
			statusPill(a.status),
			stack(
				text(a.contact_name),
				html`<span class="mono">${a.resource_id}</span>`,
			),
			text(a.purpose),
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
			eyebrow: "Pipeline",
			title: "Tasks",
			lede: "Open work first, urgent on top.",
		})}
${table(
	"Tasks",
	[
		col("Created", "time"),
		col("Status · Kind", "status"),
		col("Priority", "num"),
		col("Title · Body", "wide"),
		col("Flags", "flags"),
	],
	rows.map((t) => ({
		cls: isOpenUrgent(t) ? "is-urgent" : "",
		cells: [
			fmt.time(t.created_at),
			html`${statusPill(t.status)}${t.kind === "urgent" ? pill("urgent", "danger") : html`<span class="cell-sub">${words(t.kind)}</span>`}`,
			t.priority,
			stack(
				html`<b>${t.call_id === null ? t.title : html`<a href="/calls/${t.call_id}">${t.title}</a>`}</b>`,
				text(t.body),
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
			eyebrow: "Commerce",
			title: "Products",
			lede: "The catalogue the receptionist quotes from. A price or stock level that is not recorded reads unknown.",
		})}
${table(
	"Products",
	[
		col("SKU", "code"),
		col("Name", "name"),
		col("List price", "num"),
		col("On hand", "num"),
		col("Active", "status"),
		col("Flags", "flags"),
	],
	rows.map((p) => ({
		cells: [
			p.sku,
			p.name,
			fmt.money(p.list_price_cents, p.currency),
			p.quantity_on_hand === null ? "unknown" : p.quantity_on_hand,
			p.is_active ? "yes" : pill("inactive"),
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
	const policy = (v: number | null) => (v === null ? "none" : `v${v}`);
	return page({
		title: "Offers",
		active: "/offers",
		fmt,
		body: html`${pagehead({
			eyebrow: "Commerce",
			title: "Offers",
			lede: "Product requests waiting on the owner, and every step of a price negotiation with the policy version it ran under.",
		})}
${block(
	"Product requests",
	table(
		"Product requests",
		[
			col("Created", "time"),
			col("Status · Kind", "status"),
			col("Product", "name"),
			col("Qty · Unit price", "num"),
			col("Policy", "code"),
			col("Flags", "flags"),
		],
		data.requests.map((r) => ({
			cells: [
				fmt.time(r.created_at),
				html`${statusPill(r.status)}<span class="cell-sub">${words(r.kind)}</span>`,
				html`${r.product_name} <span class="mono chip">${r.sku}</span>`,
				stack(r.quantity, fmt.money(r.unit_price_cents, r.currency)),
				policy(r.policy_version),
				flags(r),
			],
		})),
		"No product requests yet.",
	),
)}
${block(
	"Negotiation events",
	table(
		"Negotiation events",
		[
			col("At", "time"),
			col("Decision", "status"),
			col("Product", "name"),
			col("Qty · Offered unit price", "num"),
			col("Policy version", "code"),
		],
		data.events.map((e) => ({
			cells: [
				fmt.time(e.created_at),
				statusPill(e.decision),
				html`${e.product_name} <span class="mono chip">${e.sku}</span>`,
				stack(e.quantity, fmt.money(e.offered_unit_price_cents, e.currency)),
				policy(e.policy_version),
			],
		})),
		"No negotiation events yet.",
	),
)}`,
	});
}
