import { PAYMENT_METHODS } from "../../domain/office/vocabulary.js";
import type {
	InvoiceDetail,
	InvoiceView,
} from "../../services/office/invoices.js";
import type { JobRow } from "../../services/office/job_views.js";
import {
	block,
	col,
	flags,
	label,
	links,
	pagehead,
	pill,
	said,
	stack,
	statusPill,
	table,
} from "./components.js";
import { type DocChoices, withNone } from "./doc_choices.js";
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
	LINES_EXAMPLE,
	LINES_HELP,
	linesTable,
	printPage,
	totalsList,
} from "./view_office_documents.js";

/** Invoices and the payments recorded on them. No card is ever taken or recorded. */

const state = (row: InvoiceView): SafeHtml =>
	html`${statusPill(row.state)}${row.overdue ? pill("Overdue", "danger") : ""}${row.disputed_at === null ? "" : pill("Disputed", "copper")}`;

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
			col("Marked", "flags"),
		],
		rows.map((row) => ({
			cells: [
				html`<a href="/invoices/${row.id}">${row.number}</a>`,
				stack(said(row.title), row.contact_name ?? "-"),
				state(row),
				label(row.kind),
				stack(
					fmt.money(row.total_minor, row.currency),
					row.tax_status === "unknown" ? "Tax not included" : "-",
				),
				fmt.money(row.due_minor, row.currency),
				fmt.day(row.due_on),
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
		body: html`${pagehead({ title: "Invoices", lede: OFFICE_NOTE })}
${links(["/invoices/new", "New invoice", "primary"])}
${invoicesTable("Invoices", rows, fmt)}
${block(
	"Reminders",
	html`<p>${reminders.on ? "On" : "Off"}. Each reminder waits for your yes under Waiting and sent.</p>${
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

export function invoiceFormPage(
	fmt: Formatter,
	job?: JobRow,
	choices?: DocChoices,
): SafeHtml {
	return page({
		title: "New invoice",
		active: "/invoices",
		detail: true,
		fmt,
		body: html`${pagehead({ title: "New invoice", lede: LINES_HELP })}
${
	job === undefined
		? officeTextForm(
				"invoice-draft",
				"Save the draft",
				{ name: "lines", hint: "lines", example: LINES_EXAMPLE },
				choices === undefined
					? [
							["contact_id", "contact id"],
							["job_id", "job id, or empty"],
							["title", "title"],
						]
					: [
							["contact_id", "customer", choices.contact, choices.contacts],
							["job_id", "the job, if any", "", withNone(choices.jobs)],
							["title", "title"],
						],
			)
		: officeTextForm(
				"invoice-draft",
				"Save the draft",
				{ name: "lines", hint: "lines", example: LINES_EXAMPLE },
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
				fmt.dayOf(p.received_at),
				label(p.method),
				fmt.money(p.amount_minor, p.currency),
				p.reverses_id !== null
					? "Taken back"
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
					[["due_on", "due day, such as 2030-01-31"], ...SENT_HOW],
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
						["method", "how it came", undefined, PAYMENT_METHODS],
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
		body: html`${pagehead({
			title: html`No. ${view.number}: ${said(view.title)}`,
			tags: html`${state(view)}${flags(view)}`,
			lede: html`For <a href="/contacts/${view.contact_id}">${view.contact_name ?? "the contact"}</a>.${view.job_id === null ? "" : html` On <a href="/jobs/${view.job_id}">the job</a>.`} Still open: ${fmt.money(view.due_minor, view.currency)}.`,
		})}
${linesTable(view.lines, view, fmt)}
${view.credited_minor === 0 ? "" : html`<p class="note">Already invoiced (deposits and progress), taken off: ${fmt.money(view.credited_minor, view.currency)}.</p>`}
${totalsList(view, fmt)}
${paymentsTable(view, fmt)}
${block("Next", html`${acts}${links([`/invoices/${view.id}/print`, "Print"])}`, "A payment is your record of money that came in some other way. No card number is ever taken or stored here.")}`,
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
