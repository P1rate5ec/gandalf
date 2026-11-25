import { dayWords } from "../../services/office/days.js";
import {
	getEstimate,
	listEstimates,
} from "../../services/office/estimate_views.js";
import { listPriceBook } from "../../services/office/price_book.js";
import type { SafeHtml } from "./html.js";
import type { PageContext } from "./pages.js";
import {
	estimateFormPage,
	estimatePage,
	estimatePrintPage,
	estimatesPage,
} from "./view_estimates.js";
import { priceBookImportPage, priceBookPage } from "./view_price_book.js";

/*
 * Which data feeds which office page. The routes and the static preview both render through
 * these functions. Nothing here reads a request; nothing here writes.
 */

export const renderPriceBook = async (ctx: PageContext): Promise<SafeHtml> =>
	priceBookPage(await listPriceBook(ctx.services), ctx.fmt);

export const renderEstimates = async (ctx: PageContext): Promise<SafeHtml> =>
	estimatesPage(await listEstimates(ctx.services), ctx.fmt);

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
];

/** The list pages of the navigation, with the preview's file name for each. */
export const OFFICE_LIST_PAGES: readonly {
	readonly path: string;
	readonly file: string;
	readonly render: (ctx: PageContext) => Promise<SafeHtml>;
}[] = [
	{ path: "/estimates", file: "estimates.html", render: renderEstimates },
	{ path: "/price-book", file: "price-book.html", render: renderPriceBook },
];
