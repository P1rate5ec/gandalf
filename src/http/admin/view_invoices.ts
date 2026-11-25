import type {
	InvoiceDetail,
	InvoiceView,
} from "../../services/office/invoices.js";
import type { JobRow } from "../../services/office/job_views.js";
import {
	block,
	col,
	flags,
	pagehead,
	pill,
	stack,
	statusPill,
	table,
	words,
} from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";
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

/** Invoices and the payments recorded on them. No card is ever taken or recorded. */

const state = (row: InvoiceView): SafeHtml =>
	html`${statusPill(row.state)}${row.overdue ? pill("overdue", "danger") : ""}${row.disputed_at === null ? "" : pill("disputed", "copper")}`;

export function invoicesTable(
	caption: string,
	rows: readonly InvoiceView[],
	fmt: Formatter,
): SafeHtml {
	return table(
		caption,
		[
			col("No.", "code"),
			col("What · Customer", "text"),
			col("State", "status"),
			col("Kind", "label"),
			col("Total", "num"),
			col("Still open", "num"),
			col("Due day", "label"),
			col("Flags", "flags"),
		],
		rows.map((row) => ({
			cells: [
				html`<a href="/invoices/${row.id}">${row.number}</a>`,
				stack(row.title, row.contact_name ?? "-"),
				state(row),
				words(row.kind),
				stack(
					fmt.money(row.total_minor, row.currency),
					row.tax_status === "unknown" ? "tax not included" : "-",
				),
				fmt.money(row.due_minor, row.currency),
				row.due_on ?? "-",
				flags(row),
			],
		})),
		"No invoices yet.",
	);
}

export function invoicesPage(
	rows: readonly InvoiceView[],
	reminders: { readonly on: boolean; readonly gaps: readonly string[] },
	fmt: Formatter,
): SafeHtml {
	return page({
		title: "Invoices",
		active: "/invoices",
		fmt,
		writes: true,
		body: html`${pagehead({ eyebrow: "Office", title: "Invoices", lede: OFFICE_NOTE })}
<p class="note"><a href="/invoices/new">New invoice</a></p>
${invoicesTable("Invoices", rows, fmt)}
${block(
	"Reminders",
	html`<p>${reminders.on ? "On" : "Off"}. Each reminder waits for your yes on the follow-ups page.</p>${
		reminders.gaps.length === 0
			? ""
			: html`<p class="note">Not set, so none is made: ${reminders.gaps.join(", ")}.</p>`
	}${officeButton(
		"invoice-reminders",
		reminders.on ? "Turn reminders off" : "Turn reminders on",
		{ on: reminders.on ? "no" : "yes" },
	)}`,
)}`,
	});
}

export function invoiceFormPage(fmt: Formatter, job?: JobRow): SafeHtml {
	return page({
		title: "New invoice",
		active: "/invoices",
		detail: true,
		fmt,
		writes: true,
		body: html`${pagehead({ eyebrow: "Office", title: "New invoice", lede: LINES_HELP })}
${
	job === undefined
		? officeTextForm(
				"invoice-draft",
				"Save the draft",
				{ name: "lines", hint: "lines" },
				[
					["contact_id", "contact id"],
					["job_id", "job id, or empty"],
					["title", "title"],
				],
			)
		: officeTextForm(
				"invoice-draft",
				"Save the draft",
				{ name: "lines", hint: "lines" },
				[["title", "title"]],
				{ contact_id: job.contact_id, job_id: job.id },
			)
}`,
	});
}

function paymentsTable(view: InvoiceDetail, fmt: Formatter): SafeHtml {
	return table(
		"Payments recorded",
		[
			col("Received", "time"),
			col("Way", "label"),
			col("Amount", "num"),
			col("", "label"),
		],
		view.payments.map((p) => ({
			cells: [
				fmt.time(p.received_at),
				words(p.method),
				fmt.money(p.amount_minor, p.currency),
				p.reverses_id !== null
					? "taken back"
					: p.reversed || view.state === "void"
						? "-"
						: officeButton("payment-take-back", "Take it back", {
								payment_id: p.id,
								invoice_id: view.id,
							}),
			],
		})),
		"No payment recorded.",
	);
}

export function invoicePage(view: InvoiceDetail, fmt: Formatter): SafeHtml {
	const seen = { invoice_id: view.id, total_minor: String(view.total_minor) };
	const owed = view.state === "issued" || view.state === "part_paid";
	const acts = html`${
		view.state === "draft"
			? officeForm(
					"invoice-issue",
					"Issue it",
					[
						["due_on", "due day, such as 2030-01-31"],
						["channel", "sms, email, paper or in_person", "email"],
					],
					seen,
				)
			: ""
	}${
		view.state === "awaiting_release"
			? html`${RELEASE_NOTE}${officeForm("invoice-sent-myself", "I sent it myself", [["due_on", "due day, such as 2030-01-31", view.due_on ?? ""], ...SENT_HOW], seen)}`
			: ""
	}${
		owed
			? html`${officeForm(
					"payment-record",
					"Record money received",
					[
						["amount", "amount"],
						["method", "cash, cheque, e_transfer, bank_transfer or other"],
						["received_on", "day received, such as 2030-01-31"],
					],
					{ invoice_id: view.id },
				)}${officeButton("invoice-dispute", view.disputed_at === null ? "The customer disputes it" : "No longer disputed", { invoice_id: view.id, disputed: view.disputed_at === null ? "yes" : "no" })}`
			: ""
	}${["draft", "awaiting_release", "issued"].includes(view.state) ? officeButton("invoice-void", "Void it", seen) : ""}`;
	return page({
		title: `Invoice ${view.number}`,
		active: "/invoices",
		detail: true,
		fmt,
		writes: true,
		body: html`${pagehead({
			eyebrow: "Invoice",
			title: `No. ${view.number}: ${view.title}`,
			tags: html`${state(view)}${flags(view)}`,
			lede: html`For <a href="/contacts/${view.contact_id}">${view.contact_name ?? "the contact"}</a>.${view.job_id === null ? "" : html` On <a href="/jobs/${view.job_id}">the job</a>.`} Still open: ${fmt.money(view.due_minor, view.currency)}.`,
		})}
${linesTable(view.lines, view, fmt)}
${view.credited_minor === 0 ? "" : html`<p class="note">Already invoiced (deposits and progress), taken off: ${fmt.money(view.credited_minor, view.currency)}.</p>`}
${totalsList(view, fmt)}
${paymentsTable(view, fmt)}
${block("Next", html`${acts}<p class="note"><a href="/invoices/${view.id}/print">Print</a></p>`, "A payment is your record of money that came in some other way. No card number is ever taken or stored here.")}`,
	});
}

export const invoicePrintPage = (
	view: InvoiceDetail,
	business: string | undefined,
	due: string | null,
): SafeHtml =>
	printPage({
		business,
		heading: `Invoice ${view.number}`,
		title: view.title,
		customer: view.contact_name,
		facts: [
			...(view.state === "draft" || view.state === "awaiting_release"
				? [["State", "draft, not issued"] as const]
				: view.state === "void"
					? [["State", "void"] as const]
					: []),
			...(due === null ? [] : [["Due", due] as const]),
		],
		notes: null,
		lines: view.lines,
		amounts: view,
		credited_minor: view.credited_minor,
		paid_minor: view.paid_minor,
		footer: "Please do not send card details by message or telephone.",
	});
