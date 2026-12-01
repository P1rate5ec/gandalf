import { getBusinessInfo } from "../../config/business.js";
import { toOwner } from "../../domain/design/owner_words.js";
import { followUpKey, readDeliveries } from "../../services/delivery/shown.js";
import { isUuid, type ServiceDeps } from "../../services/deps.js";
import { functionsBoard } from "../../services/follow_ups/board.js";
import {
	followUpsView,
	getOutboxMessage,
} from "../../services/follow_ups/console.js";
import { readRunning } from "../../services/heartbeats.js";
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
import { getHold } from "../../services/office/holds.js";
import {
	getUrgent,
	type UrgentRef,
} from "../../services/office/urgent_close.js";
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
import { morePage, settingsPage } from "./view_more.js";
import { holdPage, urgentPage } from "./view_tasks.js";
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

/** The leads, each with its single steps; a notice over them when an answer is shown again. */
export async function renderLeads(
	ctx: PageContext,
	notice?: string,
): Promise<SafeHtml> {
	return leadsPage(await listLeadRows(ctx.services), ctx.fmt, notice);
}

export async function renderAppointments(ctx: PageContext): Promise<SafeHtml> {
	return appointmentsPage(await listAppointmentRows(ctx.services), ctx.fmt);
}

/** The tasks, with their answers and "Add a task" (a fresh form id each time the page is made). */
export async function renderTasks(
	ctx: PageContext,
	notice?: string,
): Promise<SafeHtml> {
	return tasksPage(await listTaskRows(ctx.services), ctx.fmt, {
		form_id: ctx.services.ids.uuid(),
		...(notice === undefined ? {} : { notice }),
	});
}

/** The second page of an urgent item; undefined when nothing urgent is there (404). */
export async function renderUrgent(
	ctx: PageContext,
	ref: UrgentRef,
	notice?: string,
): Promise<SafeHtml | undefined> {
	const item = isUuid(ref.id) ? await getUrgent(ctx.services, ref) : undefined;
	return item === undefined ? undefined : urgentPage(item, ctx.fmt, notice);
}

/** The page of a held STOP; undefined when the task is no open hold (404). */
export async function renderHold(
	ctx: PageContext,
	task_id: string,
	notice?: string,
): Promise<SafeHtml | undefined> {
	const hold = isUuid(task_id)
		? await getHold(ctx.services, task_id)
		: undefined;
	return hold === undefined ? undefined : holdPage(hold, ctx.fmt, notice);
}

export async function renderProducts(ctx: PageContext): Promise<SafeHtml> {
	return productsPage(await listProductRows(ctx.services), ctx.fmt);
}

export async function renderOffers(ctx: PageContext): Promise<SafeHtml> {
	return offersPage(await listOffers(ctx.services), ctx.fmt);
}

/** The delivery records of these automatic messages (FL-119), each by its own key. */
const recordsOf = (ctx: PageContext, outbox_ids: readonly (string | null)[]) =>
	readDeliveries(ctx.services, [
		...new Set(outbox_ids.filter((id) => id !== null).map(followUpKey)),
	]);

export async function renderFunctions(ctx: PageContext): Promise<SafeHtml> {
	const now = ctx.services.clock.now();
	const rows = await functionsBoard(ctx.services, { now });
	return functionsPage(
		rows,
		ctx.fmt,
		await readRunning(ctx.services, now),
		await recordsOf(
			ctx,
			rows.flatMap((row) => [row.outbox_id, row.last?.outbox_id ?? null]),
		),
	);
}

export async function renderFollowUps(ctx: PageContext): Promise<SafeHtml> {
	const now = ctx.services.clock.now();
	const view = await followUpsView(ctx.services, { now });
	return followUpsPage(
		view,
		ctx.fmt,
		await readRunning(ctx.services, now),
		await recordsOf(ctx, [
			...view.outbox.map((row) => row.id),
			...view.queue.map((row) => row.outbox_id),
		]),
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
		: outboxMessagePage(
				message,
				ctx.fmt,
				await readRunning(ctx.services, ctx.services.clock.now()),
				await recordsOf(ctx, [message.id]),
			);
}

export const renderMore = (ctx: PageContext): SafeHtml => morePage(ctx.fmt);

export const renderSettings = (ctx: PageContext): SafeHtml =>
	settingsPage(ctx.fmt);

export function renderMessage(
	ctx: { readonly fmt: Formatter },
	title: string,
	message: string,
): SafeHtml {
	return messagePage(ctx.fmt, title, toOwner(message));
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
