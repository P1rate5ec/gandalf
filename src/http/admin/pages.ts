import { getBusinessInfo } from "../../config/business.js";
import { type Running, runningOf } from "../../domain/heartbeat/words.js";
import { isUuid, type ServiceDeps } from "../../services/deps.js";
import { functionsBoard } from "../../services/follow_ups/board.js";
import {
	followUpsView,
	getOutboxMessage,
} from "../../services/follow_ups/console.js";
import { readBeats } from "../../services/heartbeats.js";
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
import { getAssistantView } from "../../services/owner_day/assistant_view.js";
import { listProposals } from "../../services/owner_day/facts.js";
import { listUnanswered } from "../../services/owner_day/unanswered.js";
import { listCallPhotos } from "../../services/website/photos.js";
import type { Formatter } from "./format.js";
import type { SafeHtml } from "./html.js";
import { assistantPage } from "./view_assistant.js";
import { callPage, messagePage } from "./view_call.js";
import { contactPage, contactsPage } from "./view_contacts.js";
import { followUpsPage, outboxMessagePage } from "./view_follow_ups.js";
import { functionsPage } from "./view_functions.js";
import { unansweredPage } from "./view_unanswered.js";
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

const CALLS_PAGE_SIZE = 50;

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
	return callPage(found.value, ctx.fmt, await listCallPhotos(ctx.services, id));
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

/** Whether the clock runs and whether anything is sent; it opens whatever it can read. */
async function running(ctx: PageContext, now: Date): Promise<Running> {
	return runningOf(await readBeats(ctx.services), now);
}

export async function renderFunctions(ctx: PageContext): Promise<SafeHtml> {
	const now = ctx.services.clock.now();
	return functionsPage(
		await functionsBoard(ctx.services, { now }),
		ctx.fmt,
		await running(ctx, now),
	);
}

export async function renderFollowUps(ctx: PageContext): Promise<SafeHtml> {
	const now = ctx.services.clock.now();
	return followUpsPage(
		await followUpsView(ctx.services, { now }),
		ctx.fmt,
		await running(ctx, now),
	);
}

/** undefined when there is no simulated message of that id (the route answers 404). */
export async function renderOutboxMessage(
	ctx: PageContext,
	id: string,
): Promise<SafeHtml | undefined> {
	const message = await getOutboxMessage(ctx.services, id);
	return message === undefined
		? undefined
		: outboxMessagePage(message, ctx.fmt);
}

export function renderMessage(
	ctx: { readonly fmt: Formatter },
	title: string,
	message: string,
): SafeHtml {
	return messagePage(ctx.fmt, title, message);
}

export async function renderAssistant(ctx: PageContext): Promise<SafeHtml> {
	return assistantPage(await getAssistantView(ctx.services), ctx.fmt);
}

export async function renderUnanswered(ctx: PageContext): Promise<SafeHtml> {
	const { services } = ctx;
	return unansweredPage(
		{
			rows: await listUnanswered(services),
			proposals: await listProposals(services),
			current: (topic) => {
				const info = getBusinessInfo(services.config, topic);
				return info.status === "known" ? info.answer : undefined;
			},
		},
		ctx.fmt,
	);
}
