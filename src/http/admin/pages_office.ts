import {
	changeOrdersOf,
	getChangeOrder,
} from "../../services/office/change_orders.js";
import { dayWords } from "../../services/office/days.js";
import {
	deliveriesOfJob,
	deliveriesOfSupplier,
	expectedDeliveries,
} from "../../services/office/deliveries.js";
import {
	getEstimate,
	listEstimates,
} from "../../services/office/estimate_views.js";
import {
	getInvoice,
	invoicesOfJob,
	listInvoices,
} from "../../services/office/invoices.js";
import { jobChecklist } from "../../services/office/job_checklists.js";
import { getTimeEntry, jobTime } from "../../services/office/job_time.js";
import {
	getJob,
	type JobRow,
	listJobs,
} from "../../services/office/job_views.js";
import { moneyView } from "../../services/office/money.js";
import { listPriceBook } from "../../services/office/price_book.js";
import {
	requestsOfJob,
	requestsOfSupplier,
} from "../../services/office/purchases.js";
import {
	listAnswers,
	settleAnswers,
} from "../../services/office/quote_answers.js";
import { estimateLinkFor } from "../../services/office/quote_links.js";
import { invoiceReminders } from "../../services/office/reminders.js";
import {
	openSupplierCalls,
	recordsOfJob,
	recordsOfSupplier,
} from "../../services/office/supplier_words.js";
import {
	getSupplier,
	listSuppliers,
	type Supplier,
} from "../../services/office/suppliers.js";
import { customerEstimate } from "../../services/quotes/customer_view.js";
import { docChoices } from "./doc_choices.js";
import { html, type SafeHtml } from "./html.js";
import type { PageContext } from "./pages.js";
import {
	estimateFormPage,
	estimatePage,
	estimatePrintPage,
	estimatesPage,
} from "./view_estimates.js";
import {
	invoiceFormPage,
	invoicePage,
	invoicePrintPage,
	invoicesPage,
} from "./view_invoices.js";
import { jobWork, timeEntryPage } from "./view_job_work.js";
import {
	changeOrderFormPage,
	changeOrderPage,
	changeOrderPrintPage,
	jobPage,
	jobsPage,
} from "./view_jobs.js";
import { moneyPage } from "./view_money.js";
import { priceBookImportPage, priceBookPage } from "./view_price_book.js";
import {
	deliveriesTable,
	purchaseRequestFormPage,
	recordsTable,
	requestsTable,
	supplierFormPage,
	supplierPage,
	suppliersPage,
	supplierWordsFormPage,
} from "./view_suppliers.js";

/*
 * Which data feeds which office page. The routes and the static preview both render through
 * these functions. Nothing here reads a request; nothing here writes.
 */

export const renderPriceBook = async (ctx: PageContext): Promise<SafeHtml> =>
	priceBookPage(await listPriceBook(ctx.services), ctx.fmt);

export const renderEstimates = async (ctx: PageContext): Promise<SafeHtml> => {
	// D-166: customers' answers on estimate links are applied before the list is read.
	await settleAnswers(ctx.services);
	return estimatesPage(await listEstimates(ctx.services), ctx.fmt);
};

/** The customer's side of one estimate (D-166): answers, and the link while it is out. */
async function customerSide(
	ctx: PageContext,
	view: NonNullable<Awaited<ReturnType<typeof getEstimate>>>,
) {
	const answers = await listAnswers(ctx.services, { estimate_id: view.id });
	const shown =
		view.state === "sent"
			? await customerEstimate(
					ctx.services.db,
					ctx.services.config.business.name,
					view.id,
					view.version,
				)
			: undefined;
	const link =
		shown === undefined
			? undefined
			: estimateLinkFor(ctx.services, {
					id: view.id,
					version: view.version,
					validUntil: view.valid_until,
					versionMadeAt: shown.version_made_at,
				});
	return { answers, link: link ?? null };
}

export const renderJobs = async (ctx: PageContext): Promise<SafeHtml> =>
	jobsPage(await listJobs(ctx.services), ctx.fmt);

export const renderInvoices = async (ctx: PageContext): Promise<SafeHtml> =>
	invoicesPage(
		await listInvoices(ctx.services),
		await invoiceReminders(ctx.services),
		ctx.fmt,
	);

export const renderMoney = async (ctx: PageContext): Promise<SafeHtml> =>
	moneyPage(await moneyView(ctx.services), ctx.fmt);

export const renderSuppliers = async (ctx: PageContext): Promise<SafeHtml> =>
	suppliersPage(
		{
			suppliers: await listSuppliers(ctx.services),
			calls: await openSupplierCalls(ctx.services),
			deliveries: await expectedDeliveries(ctx.services),
		},
		ctx.fmt,
	);

type Detail = (ctx: PageContext, id: string) => Promise<SafeHtml | undefined>;

const ofEstimate =
	(
		render: (
			ctx: PageContext,
			view: NonNullable<Awaited<ReturnType<typeof getEstimate>>>,
		) => SafeHtml,
	): Detail =>
	async (ctx, id) => {
		await settleAnswers(ctx.services);
		const view = await getEstimate(ctx.services, id);
		return view === undefined ? undefined : render(ctx, view);
	};

const ofJob =
	(
		render: (ctx: PageContext, job: JobRow) => SafeHtml | Promise<SafeHtml>,
	): Detail =>
	async (ctx, id) => {
		const job = await getJob(ctx.services, id);
		return job === undefined ? undefined : render(ctx, job);
	};
const ofSupplier =
	(
		render: (
			ctx: PageContext,
			supplier: Supplier,
		) => SafeHtml | Promise<SafeHtml>,
	): Detail =>
	async (ctx, id) => {
		const supplier = await getSupplier(ctx.services, id);
		return supplier === undefined ? undefined : render(ctx, supplier);
	};
const callsOf = async (ctx: PageContext, id: string) =>
	(await openSupplierCalls(ctx.services)).filter((c) => c.supplier_id === id);

/** What the supplier desk has on a job. */
const suppliesOfJob = async (ctx: PageContext, id: string): Promise<SafeHtml> =>
	html`${requestsTable(await requestsOfJob(ctx.services, id), ctx.fmt)}
${recordsTable(await recordsOfJob(ctx.services, id), ctx.fmt)}
${deliveriesTable("Deliveries", await deliveriesOfJob(ctx.services, id), ctx.fmt)}`;

/** The job's checklist and time (lane jobsched). Empty if the job went meanwhile. */
const workOfJob = async (ctx: PageContext, job: JobRow): Promise<SafeHtml> => {
	const [list, time] = await Promise.all([
		jobChecklist(ctx.services, job.id),
		jobTime(ctx.services, job.id),
	]);
	return list === undefined || time === undefined
		? html``
		: jobWork(job, list, time, ctx.fmt);
};
const ofTimeEntry: Detail = async (ctx, id) => {
	const entry = await getTimeEntry(ctx.services, id);
	const job =
		entry === undefined ? undefined : await getJob(ctx.services, entry.job_id);
	return entry === undefined || job === undefined
		? undefined
		: timeEntryPage(job, entry, ctx.fmt);
};

const ofOrder =
	(
		render: (
			ctx: PageContext,
			view: NonNullable<Awaited<ReturnType<typeof getChangeOrder>>>,
		) => SafeHtml,
	): Detail =>
	async (ctx, id) => {
		const view = await getChangeOrder(ctx.services, id);
		return view === undefined ? undefined : render(ctx, view);
	};
const ofInvoice =
	(
		render: (
			ctx: PageContext,
			view: NonNullable<Awaited<ReturnType<typeof getInvoice>>>,
		) => SafeHtml,
	): Detail =>
	async (ctx, id) => {
		const view = await getInvoice(ctx.services, id);
		return view === undefined ? undefined : render(ctx, view);
	};

/** Pages of one record; undefined is a 404. */
export const OFFICE_DETAIL_PAGES: readonly {
	readonly path: string;
	readonly render: Detail;
}[] = [
	{
		path: "/estimates/:id",
		render: async (ctx, id) => {
			await settleAnswers(ctx.services);
			const view = await getEstimate(ctx.services, id);
			return view === undefined
				? undefined
				: estimatePage(view, ctx.fmt, await customerSide(ctx, view));
		},
	},
	{
		path: "/estimates/:id/revise",
		render: ofEstimate((ctx, view) => estimateFormPage(ctx.fmt, view)),
	},
	{
		path: "/estimates/:id/print",
		render: ofEstimate((ctx, view) =>
			estimatePrintPage(
				view,
				ctx.services.config.business.name,
				view.valid_until === null
					? null
					: dayWords(ctx.services, view.valid_until),
			),
		),
	},
	{
		path: "/jobs/:id",
		render: ofJob(async (ctx, job) =>
			jobPage(
				{
					job,
					orders: await changeOrdersOf(ctx.services, job.id),
					invoices: await invoicesOfJob(ctx.services, job.id),
					more: html`${await workOfJob(ctx, job)}
${await suppliesOfJob(ctx, job.id)}`,
				},
				ctx.fmt,
			),
		),
	},
	{ path: "/time-entries/:id", render: ofTimeEntry },
	{
		path: "/jobs/:id/change-order",
		render: ofJob((ctx, job) => changeOrderFormPage(job, ctx.fmt)),
	},
	{
		path: "/jobs/:id/invoice",
		render: ofJob((ctx, job) => invoiceFormPage(ctx.fmt, job)),
	},
	{
		path: "/suppliers/:id",
		render: ofSupplier(async (ctx, supplier) =>
			supplierPage(
				{
					supplier,
					requests: await requestsOfSupplier(ctx.services, supplier.id),
					records: await recordsOfSupplier(ctx.services, supplier.id),
					deliveries: await deliveriesOfSupplier(ctx.services, supplier.id),
					calls: await callsOf(ctx, supplier.id),
				},
				ctx.fmt,
			),
		),
	},
	{
		path: "/suppliers/:id/request",
		render: ofSupplier((ctx, s) => purchaseRequestFormPage(s, ctx.fmt)),
	},
	{
		path: "/suppliers/:id/words",
		render: ofSupplier(async (ctx, s) =>
			supplierWordsFormPage(s, await callsOf(ctx, s.id), ctx.fmt),
		),
	},
	{
		path: "/change-orders/:id",
		render: ofOrder((ctx, view) => changeOrderPage(view, ctx.fmt)),
	},
	{
		path: "/change-orders/:id/print",
		render: ofOrder((ctx, view) =>
			changeOrderPrintPage(view, ctx.services.config.business.name),
		),
	},
	{
		path: "/invoices/:id",
		render: ofInvoice((ctx, view) => invoicePage(view, ctx.fmt)),
	},
	{
		path: "/invoices/:id/print",
		render: ofInvoice((ctx, view) =>
			invoicePrintPage(
				view,
				ctx.services.config.business.name,
				view.due_at === null ? null : dayWords(ctx.services, view.due_at),
			),
		),
	},
];

/**
 * Forms with a text box, each on a page of its own. `contact` is the `?contact=` of the address
 * (a contact page's "New estimate"); it only picks the customer the form starts with, and only
 * when it is one of the customers offered.
 */
export const OFFICE_FORM_PAGES: readonly {
	readonly path: string;
	readonly render: (
		ctx: PageContext,
		contact?: string,
	) => SafeHtml | Promise<SafeHtml>;
}[] = [
	{
		path: "/price-book/import",
		render: (ctx) => priceBookImportPage(ctx.fmt),
	},
	{
		path: "/estimates/new",
		render: async (ctx, contact) =>
			estimateFormPage(ctx.fmt, undefined, await docChoices(ctx, contact)),
	},
	{ path: "/suppliers/new", render: (ctx) => supplierFormPage(ctx.fmt) },
	{
		path: "/invoices/new",
		render: async (ctx, contact) =>
			invoiceFormPage(ctx.fmt, undefined, await docChoices(ctx, contact)),
	},
];

/** The list pages of the navigation, with the preview's file name for each. */
export const OFFICE_LIST_PAGES: readonly {
	readonly path: string;
	readonly file: string;
	readonly render: (ctx: PageContext) => Promise<SafeHtml>;
}[] = [
	{ path: "/money", file: "money.html", render: renderMoney },
	{ path: "/estimates", file: "estimates.html", render: renderEstimates },
	{ path: "/jobs", file: "jobs.html", render: renderJobs },
	{ path: "/invoices", file: "invoices.html", render: renderInvoices },
	{ path: "/suppliers", file: "suppliers.html", render: renderSuppliers },
	{ path: "/price-book", file: "price-book.html", render: renderPriceBook },
];
