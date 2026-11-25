import type { ChangeOrderView } from "../../services/office/change_orders.js";
import type { InvoiceView } from "../../services/office/invoices.js";
import type { JobRow } from "../../services/office/job_views.js";
import type { PricedLine } from "../../services/office/lines.js";
import {
	block,
	col,
	flags,
	pagehead,
	stack,
	statusPill,
	table,
	words,
} from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";
import { invoicesTable } from "./view_invoices.js";
import {
	OFFICE_NOTE,
	officeButton,
	officeForm,
	officeTextForm,
	RELEASE_NOTE,
	SENT_HOW,
} from "./view_office_common.js";
import {
	LINES_HELP,
	linesTable,
	printPage,
	totalsList,
} from "./view_office_documents.js";

/** Jobs and their change orders. */

export function jobsPage(rows: readonly JobRow[], fmt: Formatter): SafeHtml {
	return page({
		title: "Jobs",
		active: "/jobs",
		fmt,
		writes: true,
		body: html`${pagehead({ eyebrow: "Office", title: "Jobs", lede: OFFICE_NOTE })}
${table(
	"Jobs",
	[
		col("Opened", "time"),
		col("Job · Customer", "text"),
		col("State", "status"),
		col("Estimate", "num"),
	],
	rows.map((row) => ({
		cells: [
			html`<a href="/jobs/${row.id}">${fmt.time(row.created_at)}</a>`,
			stack(jobName(row), row.contact_name ?? "-"),
			statusPill(row.status),
			row.estimate === null
				? "-"
				: fmt.money(row.estimate.total_minor, row.estimate.currency),
		],
	})),
	"No jobs yet.",
)}`,
	});
}

export const jobName = (job: JobRow): string =>
	job.estimate?.title ??
	(job.service_id === null ? "Job" : words(job.service_id));

const orderAmount = (row: ChangeOrderView, fmt: Formatter) =>
	stack(
		fmt.money(row.total_minor, row.currency),
		row.tax_status === "unknown" ? "tax not included" : "-",
	);

function ordersTable(
	rows: readonly ChangeOrderView[],
	fmt: Formatter,
): SafeHtml {
	return table(
		"Change orders",
		[
			col("No.", "code"),
			col("What", "text"),
			col("State", "status"),
			col("Total", "num"),
			col("Invoice", "label"),
			col("Flags", "flags"),
		],
		rows.map((row) => ({
			cells: [
				html`<a href="/change-orders/${row.id}">${row.number}</a>`,
				row.title,
				statusPill(row.state),
				orderAmount(row, fmt),
				row.invoice_id === null
					? row.state === "accepted"
						? "not invoiced"
						: "-"
					: html`<a href="/invoices/${row.invoice_id}">invoice</a>`,
				flags(row),
			],
		})),
		"No change orders.",
	);
}

export interface JobPageData {
	readonly job: JobRow;
	readonly orders: readonly ChangeOrderView[];
	readonly invoices: readonly InvoiceView[];
	/** What the supplier desk and the photo log add. */
	readonly more?: SafeHtml;
}

export function jobPage(data: JobPageData, fmt: Formatter): SafeHtml {
	const { job, orders } = data;
	const unbilled = orders.filter(
		(o) => o.state === "accepted" && o.invoice_id === null,
	);
	const billed = data.invoices.some(
		(i) => i.kind === "final" && i.state !== "void",
	);
	return page({
		title: jobName(job),
		active: "/jobs",
		detail: true,
		fmt,
		writes: true,
		body: html`${pagehead({
			eyebrow: "Job",
			title: jobName(job),
			tags: statusPill(job.status),
			lede: html`For <a href="/contacts/${job.contact_id}">${job.contact_name ?? "the contact"}</a>.${job.estimate === null ? "" : html` Opened from <a href="/estimates/${job.estimate.id}">estimate ${job.estimate.number}</a>.`}`,
		})}
${ordersTable(orders, fmt)}
<p class="note"><a href="/jobs/${job.id}/photos">Photos</a></p>
<p class="note"><a href="/jobs/${job.id}/change-order">New change order</a></p>
${invoicesTable("Invoices", data.invoices, fmt)}
${block(
	"Invoice this job",
	html`${
		job.estimate === null || billed
			? ""
			: html`${officeButton("invoice-job", "Draft an invoice for the estimate", { job_id: job.id, what: "estimate", change_order_ids: "" })}${
					unbilled.length === 0
						? ""
						: officeButton(
								"invoice-job",
								"Draft an invoice for the estimate and the accepted change orders",
								{
									job_id: job.id,
									what: "everything",
									change_order_ids: unbilled.map((o) => o.id).join(","),
								},
							)
				}${officeForm(
					"invoice-deposit",
					"Draft a deposit",
					[
						["amount", "amount, or empty"],
						["percent", "percent, or empty"],
					],
					{ estimate_id: job.estimate.id },
				)}`
	}${unbilled.map((o) =>
		officeButton(
			"invoice-change-order",
			`Draft an invoice for change order ${o.number}`,
			{ job_id: job.id, change_order_id: o.id },
		),
	)}<p class="note"><a href="/jobs/${job.id}/invoice">Draft an invoice from lines</a></p>`,
	OFFICE_NOTE,
)}
${data.more ?? ""}`,
	});
}

export function changeOrderFormPage(job: JobRow, fmt: Formatter): SafeHtml {
	return page({
		title: "New change order",
		active: "/jobs",
		detail: true,
		fmt,
		writes: true,
		body: html`${pagehead({
			eyebrow: "Office",
			title: `New change order: ${jobName(job)}`,
			lede: LINES_HELP,
		})}
${officeTextForm("change-order-draft", "Save the draft", { name: "lines", hint: "lines" }, [["title", "what changes"]], { job_id: job.id })}`,
	});
}

export function changeOrderPage(
	view: ChangeOrderView & { lines: readonly PricedLine[] },
	fmt: Formatter,
): SafeHtml {
	const seen = {
		change_order_id: view.id,
		total_minor: String(view.total_minor),
	};
	const step = (to: string, label: string) =>
		officeButton("change-order-step", label, { ...seen, to });
	const acts =
		view.state === "draft"
			? html`${step("approved", "Approve")}${step("cancelled", "Cancel it")}`
			: view.state === "approved"
				? html`${officeForm("change-order-send", "Send", [["channel", "sms, email, paper or in_person", "email"]], seen)}${step("cancelled", "Cancel it")}`
				: view.state === "awaiting_release"
					? html`${RELEASE_NOTE}${officeForm("change-order-sent-myself", "I sent it myself", SENT_HOW, seen)}${step("approved", "Take the message back")}${step("accepted", "Accepted: the customer agreed")}${step("cancelled", "Cancel it")}`
					: view.state === "sent"
						? html`${step("accepted", "Accepted: the customer agreed")}${step("declined", "Declined")}${step("cancelled", "Cancel it")}`
						: "";
	return page({
		title: `Change order ${view.number}`,
		active: "/jobs",
		detail: true,
		fmt,
		writes: true,
		body: html`${pagehead({
			eyebrow: "Change order",
			title: `No. ${view.number}: ${view.title}`,
			tags: html`${statusPill(view.state)}${flags(view)}`,
			lede: html`On <a href="/jobs/${view.job_id}">the job</a> for <a href="/contacts/${view.contact_id}">${view.contact_name ?? "the contact"}</a>.`,
		})}
${linesTable(view.lines, view, fmt)}
${totalsList(view, fmt)}
${block("Next", html`${acts}<p class="note"><a href="/change-orders/${view.id}/print">Print</a></p>`, "Only your recorded act accepts a change order. What a caller or a supplier said never does.")}`,
	});
}

export const changeOrderPrintPage = (
	view: ChangeOrderView & { lines: readonly PricedLine[] },
	business: string | undefined,
): SafeHtml =>
	printPage({
		business,
		heading: `Change order ${view.number}`,
		title: view.title,
		customer: view.contact_name,
		facts: view.state === "draft" ? [["State", "draft, not approved"]] : [],
		notes: null,
		lines: view.lines,
		amounts: view,
		footer: "This changes the job by the lines above.",
	});
