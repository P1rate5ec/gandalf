import { isUuid, type ServiceDeps } from "../../services/deps.js";
import {
	getCallView,
	getContactView,
	getOverview,
	listAppointmentRows,
	listCallRows,
	listContactRows,
	listLeadRows,
	listOffers,
	listProductRows,
	listTaskRows,
} from "../../services/inspection.js";
import type { Formatter } from "./format.js";
import type { SafeHtml } from "./html.js";
import { callPage, messagePage } from "./view_call.js";
import { contactPage, contactsPage } from "./view_contacts.js";
import {
	appointmentsPage,
	callsPage,
	leadsPage,
	offersPage,
	overviewPage,
	productsPage,
	tasksPage,
} from "./views.js";

/*
 * Which data feeds which page: the one place that says it. The routes in app.ts and the
 * static preview (src/cli/ui_preview.ts) both render through these functions, so the
 * preview shows exactly what the server would. Nothing here reads a request, a header or
 * a login; nothing here writes.
 */

export const CALLS_PAGE_SIZE = 50;

export interface PageContext {
	readonly services: ServiceDeps;
	readonly fmt: Formatter;
}

export async function renderOverview(ctx: PageContext): Promise<SafeHtml> {
	return overviewPage(await getOverview(ctx.services), ctx.fmt);
}

export async function renderCalls(
	ctx: PageContext,
	before?: Date,
): Promise<SafeHtml> {
	const page = await listCallRows(ctx.services, {
		limit: CALLS_PAGE_SIZE,
		...(before === undefined ? {} : { before }),
	});
	return callsPage(page, ctx.fmt);
}

/** undefined when the id is not a uuid or no such call exists (the route answers 404). */
export async function renderCall(
	ctx: PageContext,
	id: string,
): Promise<SafeHtml | undefined> {
	const found = isUuid(id) ? await getCallView(ctx.services, id) : undefined;
	if (found === undefined || !found.ok) return undefined;
	return callPage(found.value, ctx.fmt);
}

export async function renderContacts(ctx: PageContext): Promise<SafeHtml> {
	return contactsPage(await listContactRows(ctx.services), ctx.fmt);
}

/** undefined when the id is not a uuid or no such contact exists (the route answers 404). */
export async function renderContact(
	ctx: PageContext,
	id: string,
): Promise<SafeHtml | undefined> {
	const found = isUuid(id) ? await getContactView(ctx.services, id) : undefined;
	if (found === undefined || !found.ok) return undefined;
	return contactPage(found.value, ctx.fmt);
}

export async function renderLeads(ctx: PageContext): Promise<SafeHtml> {
	return leadsPage(await listLeadRows(ctx.services), ctx.fmt);
}

export async function renderAppointments(ctx: PageContext): Promise<SafeHtml> {
	return appointmentsPage(await listAppointmentRows(ctx.services), ctx.fmt);
}

export async function renderTasks(ctx: PageContext): Promise<SafeHtml> {
	return tasksPage(await listTaskRows(ctx.services), ctx.fmt);
}

export async function renderProducts(ctx: PageContext): Promise<SafeHtml> {
	return productsPage(await listProductRows(ctx.services), ctx.fmt);
}

export async function renderOffers(ctx: PageContext): Promise<SafeHtml> {
	return offersPage(await listOffers(ctx.services), ctx.fmt);
}

export function renderMessage(
	ctx: { readonly fmt: Formatter },
	title: string,
	message: string,
): SafeHtml {
	return messagePage(ctx.fmt, title, message);
}
