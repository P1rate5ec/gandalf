import type { DeliveryView } from "../../services/office/deliveries.js";
import type { PurchaseRequestView } from "../../services/office/purchases.js";
import type {
	SupplierCall,
	SupplierRecordView,
} from "../../services/office/supplier_words.js";
import type { Supplier } from "../../services/office/suppliers.js";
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
	words,
} from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";
import {
	type Field,
	OFFICE_NOTE,
	officeButton,
	officeForm,
	officeTextForm,
	SENT_HOW,
} from "./view_office_common.js";

/** Suppliers, what was asked of them, what they said, and what is expected from them. */

const WORDS_NOTE =
	"Their words, not verified. A quote, a substitution or a price change is agreed only by you, and changes no price of yours.";

export function suppliersPage(
	data: {
		readonly suppliers: readonly Supplier[];
		readonly calls: readonly SupplierCall[];
		readonly deliveries: readonly DeliveryView[];
	},
	fmt: Formatter,
): SafeHtml {
	const nameOf = (id: string | null) =>
		data.suppliers.find((s) => s.id === id)?.name ?? "not known";
	return page({
		title: "Suppliers",
		active: "/suppliers",
		fmt,
		writes: true,
		body: html`${pagehead({ eyebrow: "Office", title: "Suppliers", lede: OFFICE_NOTE })}
<p class="note"><a href="/suppliers/new">New supplier</a></p>
${table(
	"Suppliers",
	[
		col("Name", "text"),
		col("State", "status"),
		col("Telephone", "label"),
		col("Email", "label"),
		col("Flags", "flags"),
	],
	data.suppliers.map((s) => ({
		cells: [
			html`<a href="/suppliers/${s.id}">${s.name}</a>`,
			s.active ? pill("in use", "mint") : pill("out of use", "neutral"),
			s.phone ?? "-",
			s.email ?? "-",
			flags(s),
		],
	})),
	"No suppliers yet.",
)}
${deliveriesTable("Deliveries expected", data.deliveries, fmt)}
${table(
	"Supplier calls not yet on a record",
	[
		col("Call", "time"),
		col("What they said", "text"),
		col("The number is", "label"),
	],
	data.calls.map((c) => ({
		cells: [
			html`<a href="/calls/${c.call_id}">${fmt.time(c.created_at)}</a>`,
			stack(c.title, c.body),
			c.supplier_id === null
				? html`<a href="/suppliers">no supplier's</a>`
				: html`<a href="/suppliers/${c.supplier_id}">${nameOf(c.supplier_id)}'s</a>`,
		],
	})),
	"None.",
)}`,
	});
}

export function deliveriesTable(
	caption: string,
	rows: readonly DeliveryView[],
	fmt: Formatter,
	acts = false,
): SafeHtml {
	return table(
		caption,
		[
			col("Expected", "time"),
			col("Until", "time"),
			col("What · Supplier", "text"),
			col("State", "status"),
			col("Job", "label"),
			...(acts ? [col("", "label")] : []),
		],
		rows.map((d) => ({
			cells: [
				fmt.time(d.expected_from),
				fmt.time(d.expected_to),
				stack(d.items, d.supplier_name),
				html`${statusPill(d.state)}${d.late ? pill("late", "danger") : ""}${flags(d)}`,
				jobLink(d.job_id),
				...(acts
					? [
							d.state === "expected"
								? html`${officeButton("delivery-close", "Arrived", { delivery_id: d.id, supplier_id: d.supplier_id, to: "arrived" })}${officeButton("delivery-close", "Cancelled", { delivery_id: d.id, supplier_id: d.supplier_id, to: "cancelled" })}`
								: "-",
						]
					: []),
			],
		})),
		"None.",
	);
}

const jobLink = (id: string | null): SafeHtml | string =>
	id === null ? "stock" : html`<a href="/jobs/${id}">the job</a>`;

export function recordsTable(
	rows: readonly SupplierRecordView[],
	fmt: Formatter,
): SafeHtml {
	return table(
		"What they said",
		[
			col("When", "time"),
			col("Kind · Supplier", "text"),
			col("Their words", "text"),
			col("They stated", "num"),
			col("State", "status"),
			col("Job", "label"),
			col("", "label"),
		],
		rows.map((r) => ({
			cells: [
				r.call_id === null
					? fmt.time(r.created_at)
					: html`<a href="/calls/${r.call_id}">${fmt.time(r.created_at)}</a>`,
				stack(words(r.kind), r.supplier_name),
				r.said,
				fmt.money(r.amount_minor, r.currency),
				html`${statusPill(r.state)}${flags(r)}`,
				jobLink(r.job_id),
				r.state !== "recorded"
					? "-"
					: html`${officeButton("supplier-settle", "Agree", { supplier_record_id: r.id, supplier_id: r.supplier_id, agree: "yes" })}${officeButton("supplier-settle", "Refuse", { supplier_record_id: r.id, supplier_id: r.supplier_id, agree: "no" })}`,
			],
		})),
		"Nothing recorded.",
	);
}

export function requestsTable(
	rows: readonly PurchaseRequestView[],
	fmt: Formatter,
	acts = false,
): SafeHtml {
	return table(
		"Purchase requests",
		[
			col("No.", "code"),
			col("Items · Supplier", "text"),
			col("Needed by", "label"),
			col("State", "status"),
			col("Sent", "time"),
			col("Job", "label"),
			...(acts ? [col("", "label")] : []),
		],
		rows.map((r) => {
			const seen = {
				purchase_request_id: r.id,
				number: String(r.number),
				supplier_id: r.supplier_id,
			};
			return {
				cells: [
					html`<a href="/suppliers/${r.supplier_id}">${r.number}</a>`,
					stack(r.items, r.supplier_name),
					r.needed_by ?? "-",
					html`${statusPill(r.state)}${flags(r)}`,
					fmt.time(r.sent_at),
					jobLink(r.job_id),
					...(acts
						? [
								r.state === "draft"
									? officeForm(
											"purchase-send",
											"Send",
											[["channel", "sms, email, paper or in_person", "email"]],
											seen,
										)
									: r.state === "awaiting_release"
										? html`${officeForm("purchase-sent-myself", "I sent it myself", SENT_HOW, seen)}${officeButton("purchase-close", "Cancel it", { ...seen, to: "cancelled" })}`
										: r.state === "sent" || r.state === "answered"
											? officeButton("purchase-close", "Close it", {
													...seen,
													to: "closed",
												})
											: "-",
							]
						: []),
				],
			};
		}),
		"None.",
	);
}

const supplierFields = (s?: Supplier): readonly Field[] => [
	["name", "name", s?.name ?? ""],
	["phone", "telephone, or empty", s?.phone ?? ""],
	["email", "email, or empty", s?.email ?? ""],
	["contact_id", "contact id, or empty", s?.contact_id ?? ""],
	["notes", "notes, or empty", s?.notes ?? ""],
];

export function supplierFormPage(fmt: Formatter): SafeHtml {
	return page({
		title: "New supplier",
		active: "/suppliers",
		detail: true,
		fmt,
		writes: true,
		body: html`${pagehead({ eyebrow: "Office", title: "New supplier" })}
${officeForm("supplier-save", "Save", supplierFields(), { supplier_id: "", active: "yes" })}`,
	});
}

export function supplierPage(
	data: {
		readonly supplier: Supplier;
		readonly requests: readonly PurchaseRequestView[];
		readonly records: readonly SupplierRecordView[];
		readonly deliveries: readonly DeliveryView[];
		readonly calls: readonly SupplierCall[];
	},
	fmt: Formatter,
): SafeHtml {
	const { supplier } = data;
	const id = { supplier_id: supplier.id };
	const job: Field = ["job_id", "job id, or empty"];
	return page({
		title: supplier.name,
		active: "/suppliers",
		detail: true,
		fmt,
		writes: true,
		body: html`${pagehead({
			eyebrow: "Supplier",
			title: supplier.name,
			tags: html`${supplier.active ? pill("in use", "mint") : pill("out of use", "neutral")}${flags(supplier)}`,
			lede: OFFICE_NOTE,
		})}
${note(WORDS_NOTE)}
${requestsTable(data.requests, fmt, true)}
<p class="note"><a href="/suppliers/${supplier.id}/request">New purchase request</a></p>
${recordsTable(data.records, fmt)}
<p class="note"><a href="/suppliers/${supplier.id}/words">Record what they said</a></p>
${deliveriesTable("Deliveries", data.deliveries, fmt, true)}
${block(
	"A delivery they said to expect",
	officeForm(
		"delivery-plan",
		"Note it",
		[
			["items", "what"],
			job,
			["day", "day, such as 2030-01-31"],
			["from", "from, such as 08:00"],
			["to", "to, such as 12:00"],
		],
		{ ...id, purchase_request_id: "" },
	),
)}
${
	data.calls.length === 0
		? ""
		: block(
				"Calls from their number, not yet on a record",
				html`${data.calls.map(
					(c) =>
						html`<p><a href="/calls/${c.call_id}">${c.title}</a> · <code>${c.task_id}</code></p><p class="note">${c.body}</p>`,
				)}`,
				"Put the code on the record when you write down what they said.",
			)
}
${block(
	"Change this supplier",
	html`${officeForm("supplier-save", "Save", supplierFields(supplier), { ...id, active: supplier.active ? "yes" : "no" })}${officeForm("supplier-save", supplier.active ? "Take it out of use" : "Put it back into use", [], { ...id, name: supplier.name, phone: supplier.phone ?? "", email: supplier.email ?? "", contact_id: supplier.contact_id ?? "", notes: supplier.notes ?? "", active: supplier.active ? "no" : "yes" })}`,
)}`,
	});
}

export function purchaseRequestFormPage(
	supplier: Supplier,
	fmt: Formatter,
): SafeHtml {
	return page({
		title: "New purchase request",
		active: "/suppliers",
		detail: true,
		fmt,
		writes: true,
		body: html`${pagehead({
			eyebrow: "Office",
			title: `Purchase request: ${supplier.name}`,
			lede: "One item a line, with how many. No prices: it asks for a quote and orders nothing.",
		})}
${officeTextForm(
	"purchase-draft",
	"Save the draft",
	{ name: "items", hint: "items" },
	[
		["job_id", "job id, or empty for stock"],
		["needed_by", "day needed, such as 2030-01-31, or empty"],
	],
	{ supplier_id: supplier.id },
)}`,
	});
}

export function supplierWordsFormPage(
	supplier: Supplier,
	calls: readonly SupplierCall[],
	fmt: Formatter,
): SafeHtml {
	const [only] = calls;
	return page({
		title: "What they said",
		active: "/suppliers",
		detail: true,
		fmt,
		writes: true,
		body: html`${pagehead({
			eyebrow: "Office",
			title: `What ${supplier.name} said`,
			lede: WORDS_NOTE,
		})}
${officeTextForm(
	"supplier-words",
	"Record it",
	{ name: "said", hint: "their words" },
	[
		["kind", "quote, backorder, substitution, price_change or note"],
		["amount", "amount their words state, or empty"],
		["job_id", "job id, or empty"],
		["purchase_request_id", "purchase request id, or empty"],
		[
			"call_task_id",
			"code of the call, or empty",
			calls.length === 1 ? (only?.task_id ?? "") : "",
		],
	],
	{ supplier_id: supplier.id },
)}`,
	});
}
