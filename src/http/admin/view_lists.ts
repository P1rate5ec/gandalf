import type { LeadStatus } from "../../domain/shared/enums.js";
import type {
	AppointmentRow,
	LeadRow,
	NegotiationEventRow,
	ProductListRow,
	ProductRequestRow,
	TaskRow,
} from "../../services/inspection.js";
import { stepsFor } from "../../services/office/lead_steps.js";
import { HOLD_REASONS } from "../../services/office/task_acts.js";
import {
	block,
	col,
	details,
	field,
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
import { buttonForm } from "./view_functions.js";

/*
 * The list pages. Wide tables merge related columns into two-line cells (the main value,
 * a related one muted beneath); every header label and every value stays present.
 */

/** A lead's single steps, as one form with a button for each (F-03a); none for a won lead. */
function leadSteps(l: LeadRow): SafeHtml | string {
	const steps = stepsFor(l.status as LeadStatus);
	if (steps.length === 0) return "";
	return html`<form class="desk-actions" method="post" action="/leads/${l.id}/step"><input type="hidden" name="seen" value="${String(l.updated_at.getTime())}"><input type="hidden" name="from" value="leads">${steps.map(
		(step) =>
			html`<button type="submit" name="to" value="${step.to}">${step.label}</button>`,
	)}</form>`;
}

export function leadsPage(
	rows: readonly LeadRow[],
	fmt: Formatter,
	notice?: string,
): SafeHtml {
	return page({
		title: "Leads",
		active: "/leads",
		fmt,
		body: html`${pagehead({
			title: "Leads",
			lede: "Work people asked for, newest first.",
		})}
${notice === undefined ? "" : note(notice)}
${table(
	"Leads",
	[
		col("Created", "time"),
		col("Status · Marked", "status"),
		col("Contact · Kind", "name"),
		col("Job · Location", "label"),
		col("Timing · Budget", "text"),
		col("Details", "wide"),
		col("Move to", "wide"),
	],
	rows.map((l) => ({
		id: `lead-${l.id}`,
		cells: [
			fmt.time(l.created_at),
			html`${statusPill(l.status)}${l.is_verified ? pill("Verified", "mint", " pill-check") : pill("Unverified")}${flags(l)}`,
			stack(text(l.contact_name), label(l.kind)),
			stack(said(l.job_type), said(l.location_text)),
			stack(said(l.timing_text), said(l.budget_text)),
			said(l.details),
			leadSteps(l),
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

const isOpen = (t: TaskRow): boolean =>
	t.status === "open" || t.status === "in_progress";

/** Reasons the follow-up engine raises again while their cause stands (FL-106, C3). */
const COMES_BACK: ReadonlySet<string> = new Set([
	"owner_alert_skipped",
	"claim_refused",
]);

/**
 * What a row offers (F-03a): a hold is settled on its own page, an urgent item is closed on its
 * second page, other open work has Done and Cancel; a closed row offers nothing.
 */
function taskActs(t: TaskRow): SafeHtml | string {
	if (!isOpen(t)) return "";
	const back =
		t.hold_reason !== null && COMES_BACK.has(t.hold_reason)
			? html`<p class="hint">It comes back while the cause stands.</p>`
			: "";
	if (
		t.hold_reason !== null &&
		(HOLD_REASONS as readonly string[]).includes(t.hold_reason)
	)
		return html`<a href="/tasks/${t.id}/hold" class="btn">Settle this</a>`;
	if (t.kind === "urgent")
		return html`<a href="/urgent/task/${t.id}" class="btn btn-primary">Done</a>${back}`;
	const shown = { seen: String(t.updated_at.getTime()), from: "tasks" };
	return html`${buttonForm(`/tasks/${t.id}/done`, "Done", shown, "primary")}${buttonForm(`/tasks/${t.id}/cancel`, "Cancel", shown)}${back}`;
}

/** Add a task: five fields, the form's own id made as the page is made (C10). */
function addTaskForm(form_id: string): SafeHtml {
	return details(
		"Add a task",
		html`<form class="desk-card desk-form" method="post" action="/tasks/add"><input type="hidden" name="form_id" value="${form_id}">${field(
			[
				"kind",
				"Kind",
				"callback",
				[
					["callback", "Call back"],
					["follow_up", "Follow-up"],
				],
			],
		)}${field(["title", "Title"])}<label class="field"><span>More</span><textarea name="body" rows="3" maxlength="2000"></textarea></label><label class="field"><span>Due day (may be empty)</span><input type="date" name="due_on" value=""></label><button type="submit" class="btn-primary">Add the task</button></form>`,
	);
}

export function tasksPage(
	rows: readonly TaskRow[],
	fmt: Formatter,
	options: { readonly form_id: string; readonly notice?: string },
): SafeHtml {
	return page({
		title: "Tasks",
		active: "/tasks",
		fmt,
		body: html`${pagehead({
			title: "Tasks",
			lede: "Open work first, urgent on top.",
		})}
${options.notice === undefined ? "" : note(options.notice)}
${addTaskForm(options.form_id)}
${table(
	"Tasks",
	[
		col("Created", "time"),
		col("Status · Kind", "status"),
		col("What · More", "wide"),
		col("Marked", "flags"),
		col("Answer", "wide"),
	],
	rows.map((t) => ({
		id: `task-${t.id}`,
		cls: isOpenUrgent(t) ? "is-urgent" : "",
		cells: [
			fmt.time(t.created_at),
			html`${statusPill(t.status)}${t.kind === "urgent" ? pill("Urgent", "danger") : html`${t.priority > 0 ? pill("High priority", "copper") : ""}<span class="cell-sub">${label(t.kind)}</span>`}`,
			stack(
				html`<b>${t.call_id === null ? said(t.title) : html`<a href="/calls/${t.call_id}">${said(t.title)}</a>`}</b>`,
				said(t.body),
			),
			flags(t),
			taskActs(t),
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
