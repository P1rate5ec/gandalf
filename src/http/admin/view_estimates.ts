import type {
	EstimateRow,
	EstimateView,
} from "../../services/office/estimate_views.js";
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

const state = (row: EstimateRow): SafeHtml =>
	html`${statusPill(row.state)}${row.past_date ? pill("past its date", "copper") : ""}`;

export function estimatesPage(
	rows: readonly EstimateRow[],
	fmt: Formatter,
): SafeHtml {
	return page({
		title: "Estimates",
		active: "/estimates",
		fmt,
		writes: true,
		body: html`${pagehead({
			eyebrow: "Office",
			title: "Estimates",
			lede: OFFICE_NOTE,
		})}
<p class="note"><a href="/estimates/new">New estimate</a></p>
${table(
	"Estimates",
	[
		col("No.", "code"),
		col("Title · Customer", "text"),
		col("State", "status"),
		col("Version", "num"),
		col("Total", "num"),
		col("Sent", "time"),
		col("Flags", "flags"),
	],
	rows.map((row) => ({
		cells: [
			html`<a href="/estimates/${row.id}">${row.number}</a>`,
			stack(row.title, row.contact_name ?? "-"),
			state(row),
			row.version,
			stack(
				fmt.money(row.total_minor, row.currency),
				row.tax_status === "unknown" ? "tax not included" : "-",
			),
			fmt.time(row.sent_at),
			flags(row),
		],
	})),
	"No estimates yet.",
)}`,
	});
}

export function estimateFormPage(
	fmt: Formatter,
	current?: EstimateView,
): SafeHtml {
	const lineText = (current?.lines ?? [])
		.map((l) =>
			[
				l.description,
				l.quantity,
				l.unit,
				(l.unit_minor / 100).toFixed(2),
				l.tax_class,
				l.markup_bps === 0 ? "" : String(l.markup_bps / 100),
			].join(" | "),
		)
		.join("\n");
	const common = [
		["title", "title", current?.title ?? ""],
		["notes", "notes for the customer, or empty", current?.notes ?? ""],
		["valid_until", "last day, such as 2030-01-31, or empty", ""],
	] as const;
	return page({
		title: current === undefined ? "New estimate" : "New version",
		active: "/estimates",
		detail: true,
		fmt,
		writes: true,
		body: html`${pagehead({
			eyebrow: "Office",
			title:
				current === undefined
					? "New estimate"
					: `New version of estimate ${current.number}`,
			lede: LINES_HELP,
		})}
${
	current === undefined
		? officeTextForm(
				"estimate-draft",
				"Save the draft",
				{ name: "lines", hint: "lines" },
				[
					["contact_id", "contact id"],
					["lead_id", "lead id, or empty"],
					["product_request_id", "product request id, or empty"],
					...common,
				],
			)
		: officeTextForm(
				"estimate-revise",
				"Save the new version",
				{ name: "lines", hint: "lines", value: lineText },
				common,
				{ estimate_id: current.id },
			)
}`,
	});
}

export function estimatePage(view: EstimateView, fmt: Formatter): SafeHtml {
	const seen = {
		estimate_id: view.id,
		version: String(view.version),
		total_minor: String(view.total_minor),
	};
	const step = (to: string, label: string) =>
		officeButton("estimate-step", label, { ...seen, to });
	const acts =
		view.state === "draft"
			? html`${step("approved", "Approve")}${step("expired", "Close it")}`
			: view.state === "approved"
				? html`${officeForm("estimate-send", "Send", [["channel", "sms, email, paper or in_person", "email"]], seen)}${step("expired", "Close it")}`
				: view.state === "awaiting_release"
					? html`${RELEASE_NOTE}${officeForm("estimate-sent-myself", "I sent it myself", SENT_HOW, seen)}${step("approved", "Take the message back")}${step("expired", "Close it")}`
					: view.state === "sent"
						? html`${step("accepted", "Accepted by the customer")}${step("declined", "Declined")}${step("expired", "Expired")}`
						: view.state === "accepted" && view.job_id === null
							? officeButton("estimate-job", "Open the job", {
									estimate_id: view.id,
								})
							: "";
	return page({
		title: `Estimate ${view.number}`,
		active: "/estimates",
		detail: true,
		fmt,
		writes: true,
		body: html`${pagehead({
			eyebrow: "Estimate",
			title: `No. ${view.number}: ${view.title}`,
			tags: html`${state(view)}${flags(view)}`,
			lede: html`Version ${view.version} for <a href="/contacts/${view.contact_id}">${view.contact_name ?? "the contact"}</a>.`,
		})}
${view.tax_status === "unknown" ? note("No tax is configured: the total says tax is not included.") : ""}
${linesTable(view.lines, view, fmt)}
${totalsList(view, fmt)}
${block(
	"Next",
	html`${acts}${view.state === "accepted" ? "" : html`<p class="note"><a href="/estimates/${view.id}/revise">Make a new version</a></p>`}<p class="note"><a href="/estimates/${view.id}/print">Print</a></p>${view.job_id === null ? "" : html`<p class="note"><a href="/jobs/${view.job_id}">The job</a></p>`}`,
	OFFICE_NOTE,
)}`,
	});
}

export function estimatePrintPage(
	view: EstimateView,
	business: string | undefined,
	validUntil: string | null,
): SafeHtml {
	return printPage({
		business,
		heading: `Estimate ${view.number}${view.version > 1 ? `, version ${view.version}` : ""}`,
		title: view.title,
		customer: view.contact_name,
		facts: [
			...(view.state === "draft"
				? [["State", "draft, not approved"] as const]
				: []),
			...(validUntil === null ? [] : [["Holds until", validUntil] as const]),
		],
		notes: view.notes,
		lines: view.lines,
		amounts: view,
		footer:
			"This is an estimate for the lines above. Anything else is a change order.",
	});
}
