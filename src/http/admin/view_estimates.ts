import type {
	EstimateRow,
	EstimateView,
} from "../../services/office/estimate_views.js";
import type { AnswerView } from "../../services/office/quote_answers.js";
import {
	block,
	col,
	flags,
	links,
	note,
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

const state = (row: EstimateRow): SafeHtml =>
	html`${statusPill(row.state)}${row.past_date ? pill("Past its date", "copper") : ""}`;

export function estimatesPage(
	rows: readonly EstimateRow[],
	fmt: Formatter,
): SafeHtml {
	return page({
		title: "Estimates",
		active: "/estimates",
		fmt,
		body: html`${pagehead({
			title: "Estimates",
			lede: OFFICE_NOTE,
		})}
${links(["/estimates/new", "New estimate", "primary"])}
${table(
	"Estimates",
	[
		col("No.", "code"),
		col("Title · Customer", "text"),
		col("State", "status"),
		col("Version", "num"),
		col("Total", "num"),
		col("Sent", "time"),
		col("Marked", "flags"),
	],
	rows.map((row) => ({
		cells: [
			html`<a href="/estimates/${row.id}">${row.number}</a>`,
			stack(said(row.title), row.contact_name ?? "-"),
			state(row),
			row.version,
			stack(
				fmt.money(row.total_minor, row.currency),
				row.tax_status === "unknown" ? "Tax not included" : "-",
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
	choices?: DocChoices,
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
		[
			"terms",
			"terms the customer agrees to on the estimate's link, or empty",
			current?.terms ?? "",
		],
		["valid_until", "last day, such as 2030-01-31, or empty", ""],
	] as const;
	return page({
		title: current === undefined ? "New estimate" : "New version",
		active: "/estimates",
		detail: true,
		fmt,
		body: html`${pagehead({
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
				{ name: "lines", hint: "lines", example: LINES_EXAMPLE },
				[
					...(choices === undefined
						? ([
								["contact_id", "contact id"],
								["lead_id", "lead id, or empty"],
								["product_request_id", "product request id, or empty"],
							] as const)
						: ([
								["contact_id", "customer", choices.contact, choices.contacts],
								[
									"lead_id",
									"the lead it answers, if any",
									"",
									withNone(choices.leads),
								],
								[
									"product_request_id",
									"the product request it answers, if any",
									"",
									withNone(choices.requests),
								],
							] as const)),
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

/** Lane quotes (D-166): what the customer did on the estimate's link, and the link itself. */
export interface CustomerSide {
	readonly answers: readonly AnswerView[];
	/** The link while the estimate is out with the customer; null otherwise or without links. */
	readonly link: string | null;
}

const OUTCOME: Record<string, string> = {
	applied: "Applied: the estimate is accepted.",
	stale: "Not applied",
	question: "A question to answer",
};

function customerBlock(side: CustomerSide, fmt: Formatter): SafeHtml {
	if (side.answers.length === 0 && side.link === null) return html``;
	return block(
		"The customer's link",
		html`${side.link === null ? "" : html`<p>The customer reads and accepts this version at <a href="${side.link}" rel="noreferrer">its link</a>. It is in the message the estimate went out with.</p>`}
${
	side.answers.length === 0
		? html`<p>No answer from the customer yet.</p>`
		: table(
				"Answers on the link",
				[
					col("When", "time"),
					col("Version", "num"),
					col("What", "wide"),
					col("Outcome", "text"),
				],
				side.answers.map((a) => ({
					cells: [
						fmt.exact(a.answered_at),
						String(a.version),
						a.kind === "accepted"
							? html`Accepted, signed ${said(a.signer_name)}`
							: html`Asked: ${said(a.question)}`,
						a.outcome === null
							? "Not settled yet"
							: a.outcome === "stale"
								? `${OUTCOME.stale}: ${a.detail ?? ""}`
								: (OUTCOME[a.outcome] ?? a.outcome),
					],
				})),
			)
}`,
		"A typed name, a tick and the time are recorded with the exact version (decision D5). Ask counsel before the first real customer.",
	);
}

export function estimatePage(
	view: EstimateView,
	fmt: Formatter,
	side: CustomerSide = { answers: [], link: null },
): SafeHtml {
	const seen = {
		estimate_id: view.id,
		version: String(view.version),
		total_minor: String(view.total_minor),
	};
	const step = (to: string, label: string, look: "" | "primary" = "") =>
		officeButton("estimate-step", label, { ...seen, to }, look);
	const acts =
		view.state === "draft"
			? html`${step("approved", "Approve", "primary")}${step("expired", "Close it")}`
			: view.state === "approved"
				? html`${officeForm("estimate-send", "Send", SENT_HOW, seen)}${step("expired", "Close it")}`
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
		body: html`${pagehead({
			title: html`No. ${view.number}: ${said(view.title)}`,
			tags: html`${state(view)}${flags(view)}`,
			lede: html`Version ${view.version} for <a href="/contacts/${view.contact_id}">${view.contact_name ?? "the contact"}</a>.`,
		})}
${view.tax_status === "unknown" ? note("No tax is set: the total says tax is not included.") : ""}
${linesTable(view.lines, view, fmt)}
${totalsList(view, fmt)}
${view.terms === null ? "" : block("Terms", html`<p class="pre-line">${said(view.terms)}</p>`, "The customer sees and agrees to these.")}
${customerBlock(side, fmt)}
${block(
	"Next",
	html`${acts}${links(
		...(view.state === "accepted"
			? []
			: [[`/estimates/${view.id}/revise`, "Make a new version"] as const]),
		[`/estimates/${view.id}/print`, "Print"],
		...(view.job_id === null
			? []
			: [[`/jobs/${view.job_id}`, "The job"] as const]),
	)}`,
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
