import {
	changeOrdersOf,
	getChangeOrder,
} from "../../services/office/change_orders.js";
import { dayWords } from "../../services/office/days.js";
import {
	getEstimate,
	listEstimates,
} from "../../services/office/estimate_views.js";
import {
	getInvoice,
	invoicesOfJob,
	listInvoices,
} from "../../services/office/invoices.js";
import {
	getJob,
	type JobRow,
	listJobs,
} from "../../services/office/job_views.js";
import { listPriceBook } from "../../services/office/price_book.js";
import { invoiceReminders } from "../../services/office/reminders.js";
import type { SafeHtml } from "./html.js";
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
import {
	changeOrderFormPage,
	changeOrderPage,
	changeOrderPrintPage,
	jobPage,
	jobsPage,
} from "./view_jobs.js";
import { priceBookImportPage, priceBookPage } from "./view_price_book.js";

/*
 * Which data feeds which office page. The routes and the static preview both render through
 * these functions. Nothing here reads a request; nothing here writes.
 */

export const renderPriceBook = async (ctx: PageContext): Promise<SafeHtml> =>
	priceBookPage(await listPriceBook(ctx.services), ctx.fmt);

export const renderEstimates = async (ctx: PageContext): Promise<SafeHtml> =>
	estimatesPage(await listEstimates(ctx.services), ctx.fmt);

export const renderJobs = async (ctx: PageContext): Promise<SafeHtml> =>
	jobsPage(await listJobs(ctx.services), ctx.fmt);

export const renderInvoices = async (ctx: PageContext): Promise<SafeHtml> =>
	invoicesPage(
		await listInvoices(ctx.services),
		await invoiceReminders(ctx.services),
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
		render: ofEstimate((ctx, view) => estimatePage(view, ctx.fmt)),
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
				},
				ctx.fmt,
			),
		),
	},
	{
		path: "/jobs/:id/change-order",
		render: ofJob((ctx, job) => changeOrderFormPage(job, ctx.fmt)),
	},
	{
		path: "/jobs/:id/invoice",
		render: ofJob((ctx, job) => invoiceFormPage(ctx.fmt, job)),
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

/** Forms with a text box, each on a page of its own. */
export const OFFICE_FORM_PAGES: readonly {
	readonly path: string;
	readonly render: (ctx: PageContext) => SafeHtml;
}[] = [
	{
		path: "/price-book/import",
		render: (ctx) => priceBookImportPage(ctx.fmt),
	},
	{ path: "/estimates/new", render: (ctx) => estimateFormPage(ctx.fmt) },
	{ path: "/invoices/new", render: (ctx) => invoiceFormPage(ctx.fmt) },
];

/** The list pages of the navigation, with the preview's file name for each. */
export const OFFICE_LIST_PAGES: readonly {
	readonly path: string;
	readonly file: string;
	readonly render: (ctx: PageContext) => Promise<SafeHtml>;
}[] = [
	{ path: "/estimates", file: "estimates.html", render: renderEstimates },
	{ path: "/jobs", file: "jobs.html", render: renderJobs },
	{ path: "/invoices", file: "invoices.html", render: renderInvoices },
	{ path: "/price-book", file: "price-book.html", render: renderPriceBook },
];
