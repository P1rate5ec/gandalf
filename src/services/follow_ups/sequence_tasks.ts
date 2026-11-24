import { and, eq, gte, inArray, isNotNull, lte } from "drizzle-orm";
import {
	appointments,
	followUpQueue,
	leads,
	productRequests,
	quoteSentEvents,
} from "../../db/schema.js";
import { triggerRuns } from "../../domain/automations/engine/switches.js";
import { AUTOMATION_FUNCTIONS } from "../../domain/automations/index.js";
import { LISTED_DEFAULTS } from "../../domain/automations/run/settings.js";
import { markPassed } from "./builders_quotes.js";
import { leadReached } from "./builders_visits.js";
import type { FollowUpContext } from "./context.js";
import { DAY_MS, MAX_SOURCES, MINUTE_MS, staleMs } from "./drafts.js";
import { raiseFollowUpTask } from "./owner_tasks.js";

/*
 * What ends with the owner: a lead still not reached after the last text (4), an estimate
 * or a quote whose last day mark has passed (8, 27), and a cancelled visit that nobody
 * rebooked (14, which sends nothing). One task per record, once, only under its switch.
 */

async function unreachedLeads(ctx: FollowUpContext): Promise<number> {
	const { settings } = ctx;
	if (!triggerRuns("new_lead_not_reached", ctx.switches).runs) return 0;
	const wait = settings.lead_wait_minutes;
	const second = settings.lead_second_wait_minutes;
	if (wait === undefined || second === undefined) return 0;
	const times = settings.lead_follow_up_max_sends ?? 1;
	const ended = (wait + times * second) * MINUTE_MS;
	const rows = await ctx.deps.db
		.select()
		.from(leads)
		.where(
			and(
				eq(leads.status, "new"),
				isNotNull(leads.contactId),
				lte(leads.createdAt, new Date(ctx.now_ms - ended)),
				gte(leads.createdAt, new Date(ctx.now_ms - ended - staleMs(ctx))),
			),
		)
		.limit(MAX_SOURCES);
	let opened = 0;
	for (const row of rows) {
		if (row.contactId === null) continue;
		/* "If still unreached after": only a lead that was actually texted. */
		const [texted] = await ctx.deps.db
			.select({ id: followUpQueue.id })
			.from(followUpQueue)
			.where(
				and(
					eq(followUpQueue.triggerId, "new_lead_not_reached"),
					eq(followUpQueue.sourceId, row.id),
					eq(followUpQueue.state, "sent"),
				),
			)
			.limit(1);
		if (texted === undefined) continue;
		if (await leadReached(ctx, { ...row, contactId: row.contactId })) continue;
		opened += await once(ctx, {
			key: `sequence:lead_not_reached:${row.id}`,
			reason: "lead_not_reached",
			title: "A new lead was texted and has not answered: please call",
			contact_id: row.contactId,
			lead_id: row.id,
		});
	}
	return opened;
}

async function quotesEnded(
	ctx: FollowUpContext,
	kind: "estimate" | "quote",
): Promise<number> {
	const trigger =
		kind === "estimate" ? "estimate_day_2_5_10" : "product_quote_day_2_5_10";
	if (!triggerRuns(trigger, ctx.switches).runs) return 0;
	const days =
		kind === "estimate"
			? (ctx.settings.estimate_days ?? LISTED_DEFAULTS.estimate_days)
			: (ctx.settings.product_quote_days ?? LISTED_DEFAULTS.product_quote_days);
	const since = new Date(
		ctx.now_ms - (Math.max(...days) + 2) * DAY_MS - staleMs(ctx),
	);
	const events = await ctx.deps.db
		.select()
		.from(quoteSentEvents)
		.where(gte(quoteSentEvents.sentAt, since))
		.limit(MAX_SOURCES);
	const open = new Map<
		string,
		{ sent: number; contact_id: string | null; lead_id?: string }
	>();
	const ids = events
		.map((e) => (kind === "estimate" ? e.leadId : e.productRequestId))
		.filter((id) => id !== null);
	if (ids.length === 0) return 0;
	const rows =
		kind === "estimate"
			? await ctx.deps.db
					.select({ id: leads.id, contactId: leads.contactId })
					.from(leads)
					.where(and(inArray(leads.id, ids), eq(leads.status, "quoted")))
			: await ctx.deps.db
					.select({
						id: productRequests.id,
						contactId: productRequests.contactId,
					})
					.from(productRequests)
					.where(
						and(
							inArray(productRequests.id, ids),
							eq(productRequests.status, "approved"),
						),
					);
	for (const row of rows) {
		const sent = Math.max(
			...events
				.filter((e) => (e.leadId ?? e.productRequestId) === row.id)
				.map((e) => e.sentAt.getTime()),
		);
		open.set(row.id, {
			sent,
			contact_id: row.contactId,
			...(kind === "estimate" ? { lead_id: row.id } : {}),
		});
	}
	let opened = 0;
	for (const [id, row] of open) {
		if (!markPassed(ctx, row.sent, days)) continue;
		opened += await once(ctx, {
			key: `sequence:${kind}_ended:${id}:${row.sent}`,
			reason: `${kind}_follow_up_ended`,
			title:
				kind === "estimate"
					? "An estimate's follow-ups have ended with no answer recorded"
					: "A product quote's follow-ups have ended with no answer recorded",
			contact_id: row.contact_id,
			...(row.lead_id === undefined ? {} : { lead_id: row.lead_id }),
		});
	}
	return opened;
}

/** 14: the registry gives it no outbound trigger, so what follows a cancellation is a task. */
async function cancelledVisits(ctx: FollowUpContext): Promise<number> {
	const { db } = ctx.deps;
	const fn = AUTOMATION_FUNCTIONS.find((f) => f.number === 14);
	const wait = ctx.settings.cancellation_task_wait_minutes;
	if (fn === undefined || ctx.switches[fn.switch.key] !== true) return 0;
	if (wait === undefined) return 0;
	const rows = await db
		.select()
		.from(appointments)
		.where(
			and(
				eq(appointments.status, "cancelled"),
				lte(appointments.updatedAt, new Date(ctx.now_ms - wait * MINUTE_MS)),
				gte(
					appointments.updatedAt,
					new Date(ctx.now_ms - wait * MINUTE_MS - staleMs(ctx)),
				),
			),
		)
		.limit(MAX_SOURCES);
	let opened = 0;
	for (const row of rows) {
		const later = await db
			.select({ id: appointments.id, from: appointments.rescheduledFromId })
			.from(appointments)
			.where(
				and(
					eq(appointments.contactId, row.contactId),
					eq(appointments.status, "booked"),
				),
			);
		const moved = await db
			.select({ id: appointments.id })
			.from(appointments)
			.where(eq(appointments.rescheduledFromId, row.id))
			.limit(1);
		if (later.length > 0 || moved.length > 0) continue;
		opened += await once(ctx, {
			key: `sequence:visit_cancelled:${row.id}`,
			reason: "visit_cancelled",
			title: "A visit was cancelled and not booked again: offer another time",
			contact_id: row.contactId,
			...(row.leadId === null ? {} : { lead_id: row.leadId }),
		});
	}
	return opened;
}

/** Once per record, whether or not the owner has closed the task since. */
async function once(
	ctx: FollowUpContext,
	task: {
		key: string;
		reason: string;
		title: string;
		contact_id: string | null;
		lead_id?: string;
	},
): Promise<number> {
	const { opened } = await raiseFollowUpTask(ctx.deps, {
		dedupe_key: task.key,
		reason: task.reason,
		title: task.title,
		detail: null,
		urgent: false,
		contact_id: task.contact_id,
		...(task.lead_id === undefined ? {} : { lead_id: task.lead_id }),
		once: true,
	});
	return opened ? 1 : 0;
}

export async function raiseSequenceTasks(
	ctx: FollowUpContext,
): Promise<number> {
	return (
		(await unreachedLeads(ctx)) +
		(await quotesEnded(ctx, "estimate")) +
		(await quotesEnded(ctx, "quote")) +
		(await cancelledVisits(ctx))
	);
}
