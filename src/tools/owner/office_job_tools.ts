import { z } from "zod";
import {
	INVOICE_STATES,
	PAYMENT_METHODS,
} from "../../domain/office/vocabulary.js";
import {
	changeOrdersOf,
	draftChangeOrder,
	getChangeOrder,
	sendChangeOrder,
	stepChangeOrder,
} from "../../services/office/change_orders.js";
import {
	draftDeposit,
	draftInvoiceFromLines,
	draftJobInvoice,
} from "../../services/office/invoice_drafts.js";
import {
	getInvoice,
	type InvoiceView,
	invoicesOfJob,
	issueInvoice,
	listInvoices,
	recordPayment,
	reversePayment,
	setInvoiceDisputed,
	voidInvoice,
} from "../../services/office/invoices.js";
import {
	getJob,
	type JobRow,
	listJobs,
} from "../../services/office/job_views.js";
import { WRITTEN_CHANNELS } from "../../services/office/messages.js";
import { createPayLink } from "../../services/payments/pay_links.js";
import {
	amount,
	found,
	originOf,
	outside,
	ownerWords,
	settle,
	uuid,
	uuidOrBlank,
} from "./office_common.js";
import { lineData, lines } from "./office_estimate_tools.js";
import {
	changeOrderRecord,
	invoiceRecord,
	paymentRecord,
	totalOf,
	withAddress,
} from "./office_records.js";
import { type AnyOwnerTool, defineOwnerTool } from "./types.js";

/**
 * Jobs, change orders, invoices and payments, for the owner's agents. Drafts are free; every
 * act on what a customer owes waits for the owner's yes. A payment is the owner's record of
 * money that came in: no tool takes money, and a card has no place in any argument.
 */

const jobData = (j: JobRow) => ({
	job_id: j.id,
	contact_id: j.contact_id,
	lead_id: j.lead_id,
	service_id: j.service_id,
	status: j.status,
	estimate:
		j.estimate === null
			? null
			: {
					estimate_id: j.estimate.id,
					number: j.estimate.number,
					total_minor: j.estimate.total_minor,
					currency: j.estimate.currency,
				},
});
const jobWords = (j: JobRow) =>
	outside("jobs.record", j.id, {
		customer: j.contact_name,
		work: j.estimate?.title,
	});

const jobsList = defineOwnerTool({
	name: "jobs_list",
	scope: "owner",
	description: "Jobs, newest first.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "list jobs",
	async execute(ctx) {
		const rows = (await listJobs(ctx.deps)).slice(0, 50);
		return found({ jobs: rows.map(jobData) }, rows.map(jobWords));
	},
});

const jobGet = defineOwnerTool({
	name: "job_get",
	scope: "owner",
	description: "One job with its change orders and invoices.",
	args: z.strictObject({ job_id: uuid }),
	effects: () => ["read"],
	summary: () => "read a job",
	async execute(ctx, a) {
		const job = await getJob(ctx.deps, a.job_id);
		if (job === undefined) return { status: "refused", code: "not_found" };
		const orders = await changeOrdersOf(ctx.deps, job.id);
		const bills = await invoicesOfJob(ctx.deps, job.id);
		return found(
			{
				...jobData(job),
				change_orders: orders.map((o) => ({
					change_order_id: o.id,
					number: o.number,
					state: o.state,
					total_minor: o.total_minor,
					currency: o.currency,
					invoice_id: o.invoice_id,
				})),
				invoices: bills.map(invoiceData),
			},
			[
				jobWords(job),
				...orders.map((o) =>
					outside("change_orders.record", o.id, { title: o.title }),
				),
			],
		);
	},
});

const changeDraft = defineOwnerTool({
	name: "change_order_draft",
	scope: "owner",
	description:
		"Draft a change order on a job, priced like an estimate: from the price book or prices the owner stated, never your own. Nothing is sent.",
	args: z.strictObject({
		job_id: uuid,
		title: z.string().min(1).max(200),
		lines,
	}),
	effects: () => ["draft"],
	summary: () => "draft a change order",
	execute: (ctx, a) => settle(draftChangeOrder(ctx.deps, a, originOf(ctx))),
});

const changeGet = defineOwnerTool({
	name: "change_order_get",
	scope: "owner",
	description: "One change order with its lines.",
	args: z.strictObject({ change_order_id: uuid }),
	effects: () => ["read"],
	summary: () => "read a change order",
	async execute(ctx, a) {
		const view = await getChangeOrder(ctx.deps, a.change_order_id);
		if (view === undefined) return { status: "refused", code: "not_found" };
		const { title, contact_name, lines: held, ...rest } = view;
		return found({ ...rest, lines: held.map(lineData) }, [
			outside("change_orders.record", view.id, {
				title,
				customer: contact_name,
			}),
			...held.map((l, i) =>
				outside("change_orders.line", `${i + 1}`, {
					description: l.description,
				}),
			),
		]);
	},
});

const seenOrder = {
	change_order_id: uuid,
	number: z.number().int().positive(),
	total_minor: z.number().int().min(0),
};
const changeStep = defineOwnerTool({
	name: "change_order_step",
	scope: "owner",
	description:
		"Record what was decided about a change order: approved (by the owner), accepted, declined or cancelled. Only the owner's yes accepts one; what a customer said on a call does not.",
	args: z.strictObject({
		...seenOrder,
		to: z.enum(["approved", "accepted", "declined", "cancelled"]),
	}),
	effects: () => ["crm_record"],
	summary: (a, r) => `mark change order ${a.number}${totalOf(r)}, as ${a.to}`,
	record: changeOrderRecord,
	execute: (ctx, a) => settle(stepChangeOrder(ctx.deps, a)),
});

const changeSend = defineOwnerTool({
	name: "change_order_send",
	scope: "owner",
	description:
		"Put an approved change order in the outbox, where it waits for the owner's release. The owner is asked to approve it.",
	args: z.strictObject({ ...seenOrder, channel: z.enum(WRITTEN_CHANNELS) }),
	effects: () => ["crm_record"],
	summary: (a, r) =>
		`put change order ${a.number}${totalOf(r)}, in the outbox by ${a.channel}, for your release`,
	record: async (ctx, a) =>
		withAddress(ctx, await changeOrderRecord(ctx, a), a.channel),
	execute: (ctx, a) => settle(sendChangeOrder(ctx.deps, a)),
});

const invoiceData = (i: InvoiceView) => ({
	invoice_id: i.id,
	number: i.number,
	kind: i.kind,
	state: i.state,
	overdue: i.overdue,
	disputed: i.disputed_at !== null,
	contact_id: i.contact_id,
	job_id: i.job_id,
	currency: i.currency,
	tax_status: i.tax_status,
	credited_minor: i.credited_minor,
	total_minor: i.total_minor,
	paid_minor: i.paid_minor,
	due_minor: i.due_minor,
	due_on: i.due_on,
});

const invoicesList = defineOwnerTool({
	name: "invoices_list",
	scope: "owner",
	description: "Invoices, newest first; any state, one state, or overdue.",
	args: z.strictObject({
		state: z.enum(["any", "overdue", ...INVOICE_STATES]),
	}),
	effects: () => ["read"],
	summary: () => "list invoices",
	async execute(ctx, a) {
		const rows = (await listInvoices(ctx.deps))
			.filter(
				(i) =>
					a.state === "any" ||
					(a.state === "overdue" ? i.overdue : i.state === a.state),
			)
			.slice(0, 50);
		return found(
			{ invoices: rows.map(invoiceData) },
			rows.map((i) =>
				outside("invoices.record", i.id, {
					title: i.title,
					customer: i.contact_name,
				}),
			),
		);
	},
});

const invoiceGet = defineOwnerTool({
	name: "invoice_get",
	scope: "owner",
	description: "One invoice with its lines and payments.",
	args: z.strictObject({ invoice_id: uuid }),
	effects: () => ["read"],
	summary: () => "read an invoice",
	async execute(ctx, a) {
		const view = await getInvoice(ctx.deps, a.invoice_id);
		if (view === undefined) return { status: "refused", code: "not_found" };
		return found(
			{
				...invoiceData(view),
				lines: view.lines.map(lineData),
				payments: view.payments,
			},
			[
				outside("invoices.record", view.id, {
					title: view.title,
					customer: view.contact_name,
				}),
			],
		);
	},
});

const draftBill = defineOwnerTool({
	name: "invoice_draft",
	scope: "owner",
	description:
		"Draft an invoice from lines priced like an estimate's: price book or prices the owner stated. Nothing is sent.",
	args: z.strictObject({
		contact_id: uuid,
		job_id: uuidOrBlank,
		kind: z.enum(["progress", "other"]),
		title: z.string().min(1).max(200),
		lines,
	}),
	effects: () => ["draft"],
	summary: () => "draft an invoice",
	execute: (ctx, a) =>
		settle(draftInvoiceFromLines(ctx.deps, a, originOf(ctx))),
});

const draftJobBill = defineOwnerTool({
	name: "invoice_draft_job",
	scope: "owner",
	description:
		"Draft a job's invoice from what was agreed: its accepted estimate, less the deposits and progress invoices already issued, and accepted change orders. Nothing is sent.",
	args: z.strictObject({
		job_id: uuid,
		include_estimate: z.boolean(),
		change_order_ids: z.array(uuid).max(50),
	}),
	effects: () => ["draft"],
	summary: () => "draft a job's invoice",
	execute: (ctx, a) => settle(draftJobInvoice(ctx.deps, a)),
});

const deposit = defineOwnerTool({
	name: "invoice_draft_deposit",
	scope: "owner",
	description:
		"Draft a deposit invoice on an accepted estimate: the amount or the percentage the owner stated, never your own.",
	args: z.strictObject({
		estimate_id: uuid,
		amount: z.string().max(20).describe('a plain amount, or ""'),
		percent: z.string().max(10).describe('a percentage such as 30, or ""'),
		owner_words: ownerWords,
	}),
	effects: () => ["draft"],
	summary: () => "draft a deposit invoice",
	execute: (ctx, a) => settle(draftDeposit(ctx.deps, a, originOf(ctx))),
});

const seenInvoice = {
	invoice_id: uuid,
	number: z.number().int().positive(),
	total_minor: z.number().int().min(0),
};
const issue = defineOwnerTool({
	name: "invoice_issue",
	scope: "owner",
	description:
		"Put a draft invoice with its due day in the outbox, where it waits for the owner's release; it is issued from then. The owner is asked to approve it. One the owner handed over themselves goes through document_sent_myself.",
	args: z.strictObject({
		...seenInvoice,
		due_on: z.iso.date(),
		channel: z.enum(WRITTEN_CHANNELS),
	}),
	effects: () => ["crm_record"],
	summary: (a, r) =>
		`put invoice ${a.number}${totalOf(r)}, due ${a.due_on}, in the outbox by ${a.channel}, for your release`,
	record: async (ctx, a) =>
		withAddress(ctx, await invoiceRecord(ctx, a), a.channel),
	execute: (ctx, a) => settle(issueInvoice(ctx.deps, a)),
});

const voidBill = defineOwnerTool({
	name: "invoice_void",
	scope: "owner",
	description:
		"Void a draft or unpaid invoice. The owner is asked to approve it.",
	args: z.strictObject(seenInvoice),
	effects: () => ["crm_record"],
	summary: (a, r) => `void invoice ${a.number}${totalOf(r)}`,
	record: invoiceRecord,
	execute: (ctx, a) => settle(voidInvoice(ctx.deps, a)),
});

const dispute = defineOwnerTool({
	name: "invoice_dispute",
	scope: "owner",
	description:
		"Record that a customer disputes an invoice (no reminder goes out), or that it is settled. The owner is asked to approve it.",
	args: z.strictObject({ invoice_id: uuid, disputed: z.boolean() }),
	effects: () => ["crm_record"],
	summary: (a) =>
		a.disputed
			? "record that an invoice is disputed"
			: "record that an invoice's dispute is settled",
	record: invoiceRecord,
	execute: (ctx, a) => settle(setInvoiceDisputed(ctx.deps, a)),
});

const payment = defineOwnerTool({
	name: "payment_record",
	scope: "owner",
	description:
		"Record money the owner says came in. Never a card: a card payment is not recorded here. The owner is asked to approve it.",
	args: z.strictObject({
		invoice_id: uuid,
		number: z.number().int().positive(),
		amount,
		method: z.enum(PAYMENT_METHODS),
		received_on: z.iso.date(),
		owner_words: ownerWords,
	}),
	effects: () => ["crm_record"],
	summary: (a) =>
		`record a payment of ${a.amount} on invoice ${a.number}, ${a.method.replace("_", " ")}, received ${a.received_on}`,
	record: invoiceRecord,
	execute: (ctx, { owner_words, ...a }) =>
		settle(
			recordPayment(ctx.deps, a, { origin: originOf(ctx), words: owner_words }),
		),
});

/**
 * D-181: a hosted checkout page at the payment provider for what is still owed (pricing decides,
 * never the agent), and a message carrying its address that waits for the owner's release. No
 * card detail is ever asked for or seen: the customer types it on the provider's page.
 */
const payLink = defineOwnerTool({
	name: "invoice_pay_link",
	scope: "owner",
	description:
		"Make an online pay link for what is still owed on an issued invoice, and put the message carrying it in the outbox, where it waits for the owner's release. Give the number, the total and the balance from invoice_get. Never ask for or take a card number. The owner is asked to approve it.",
	args: z.strictObject({
		...seenInvoice,
		balance_minor: z.number().int().min(1),
		channel: z.enum(WRITTEN_CHANNELS),
	}),
	effects: () => ["crm_record"],
	summary: (a, r) =>
		`make a pay link for invoice ${a.number}${totalOf(r)} and put it in the outbox by ${a.channel}, for your release`,
	record: async (ctx, a) =>
		withAddress(ctx, await invoiceRecord(ctx, a), a.channel),
	async execute(ctx, a) {
		if (ctx.payments === undefined)
			return {
				status: "refused",
				code: "not_allowed",
				data: {
					message:
						"Online payment is not switched on: there is no payment provider set up.",
				},
			};
		// The page's last moment goes out as an ISO string (found() writes JSON).
		return settle(createPayLink(ctx.deps, ctx.payments, a));
	},
});

const payBack = defineOwnerTool({
	name: "payment_take_back",
	scope: "owner",
	description:
		"Take back one wrongly recorded payment. The owner is asked to approve it.",
	args: z.strictObject({ payment_id: uuid }),
	effects: () => ["crm_record"],
	summary: () => "take back a recorded payment",
	record: paymentRecord,
	execute: (ctx, a) => settle(reversePayment(ctx.deps, a)),
});

export const JOB_TOOLS: readonly AnyOwnerTool[] = [
	jobsList,
	jobGet,
	changeDraft,
	changeGet,
	changeStep,
	changeSend,
	invoicesList,
	invoiceGet,
	draftBill,
	draftJobBill,
	deposit,
	issue,
	voidBill,
	dispute,
	payment,
	payLink,
	payBack,
];
