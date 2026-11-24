import { and, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import {
	calls,
	complaints,
	contacts,
	followUpQueue,
	inboundMessages,
	jobs,
	leads,
	messageConsents,
	productRequests,
	quoteSentEvents,
} from "../../db/schema.js";
import { LISTED_DEFAULTS } from "../../domain/automations/run/settings.js";
import { markPassed } from "./builders_quotes.js";
import type { FollowUpContext } from "./context.js";
import { MAX_SOURCES } from "./drafts.js";

/* What the audiences read about people: who may be written to, and when they were heard. */

export type Ids = readonly string[];
export type Job = typeof jobs.$inferSelect;

/** Contacts with marketing consent standing now, no open complaint, and not erased. */
export async function reachable(
	ctx: FollowUpContext,
	contact_id: string | undefined,
): Promise<string[]> {
	const rows = await ctx.deps.db
		.selectDistinct({ id: contacts.id })
		.from(contacts)
		.innerJoin(messageConsents, eq(messageConsents.contactId, contacts.id))
		.where(
			and(
				isNull(contacts.deletedAt),
				contact_id === undefined ? undefined : eq(contacts.id, contact_id),
				eq(messageConsents.purpose, "marketing"),
				eq(messageConsents.status, "given"),
				isNull(messageConsents.revokedAt),
				or(
					isNull(messageConsents.expiresAt),
					gt(messageConsents.expiresAt, ctx.now),
				),
				sql`not exists (select 1 from ${complaints} where ${complaints.contactId} = ${contacts.id} and ${complaints.status} = 'open')`,
			),
		)
		.limit(MAX_SOURCES + 1);
	return rows.map((row) => row.id);
}

/** Completed jobs, oldest first. */
export async function completed(
	ctx: FollowUpContext,
	ids: Ids,
	as_of: number,
): Promise<Job[]> {
	if (ids.length === 0) return [];
	return ctx.deps.db
		.select()
		.from(jobs)
		.where(
			and(
				inArray(jobs.contactId, [...ids]),
				eq(jobs.status, "completed"),
				lte(jobs.completedAt, new Date(as_of)),
			),
		)
		.orderBy(jobs.completedAt);
}

export const latestJobs = (rows: readonly Job[]): Map<string, Job> =>
	new Map(rows.map((row) => [row.contactId, row]));

export function latestOf(
	rows: readonly { contact: string | null; at: Date }[],
): Map<string, number> {
	const out = new Map<string, number>();
	for (const { contact, at } of rows)
		if (contact !== null)
			out.set(contact, Math.max(out.get(contact) ?? 0, at.getTime()));
	return out;
}

export async function fulfilled(
	ctx: FollowUpContext,
	ids: Ids,
): Promise<Map<string, number>> {
	if (ids.length === 0) return new Map();
	const rows = await ctx.deps.db
		.select({
			contact: productRequests.contactId,
			at: productRequests.updatedAt,
		})
		.from(productRequests)
		.where(
			and(
				inArray(productRequests.contactId, [...ids]),
				eq(productRequests.status, "fulfilled"),
			),
		);
	return latestOf(rows);
}

/** The latest call or reply of each contact. */
export async function lastHeard(
	ctx: FollowUpContext,
	ids: Ids,
): Promise<Map<string, number>> {
	if (ids.length === 0) return new Map();
	const called = await ctx.deps.db
		.select({ contact: calls.contactId, at: calls.startedAt })
		.from(calls)
		.where(
			and(inArray(calls.contactId, [...ids]), eq(calls.direction, "inbound")),
		);
	const wrote = await ctx.deps.db
		.select({
			contact: inboundMessages.contactId,
			at: inboundMessages.receivedAt,
		})
		.from(inboundMessages)
		.where(inArray(inboundMessages.contactId, [...ids]));
	return latestOf([...called, ...wrote]);
}

/** 5 and 11 stand aside while 4, 8, 12, 24 or 27 is at work on the same person. */
export async function followedUpElsewhere(
	ctx: FollowUpContext,
	ids: Ids,
): Promise<Set<string>> {
	if (ids.length === 0) return new Set();
	const { db } = ctx.deps;
	const queued = await db
		.select({ ref: followUpQueue.contactRef })
		.from(followUpQueue)
		.where(
			and(
				inArray(followUpQueue.contactRef, [...ids]),
				inArray(followUpQueue.state, ["queued", "leased", "pending_approval"]),
				inArray(followUpQueue.triggerId, [
					"new_lead_not_reached",
					"estimate_day_2_5_10",
					"product_quote_day_2_5_10",
					"hold_about_to_lapse",
					"hold_not_gone_ahead",
					"no_show_rebook",
				]),
			),
		);
	const out = new Set(queued.map((row) => row.ref));
	const quotes = await db
		.select({
			sent: quoteSentEvents.sentAt,
			lead: quoteSentEvents.leadId,
			of: leads.contactId,
			by: productRequests.contactId,
		})
		.from(quoteSentEvents)
		.leftJoin(leads, eq(leads.id, quoteSentEvents.leadId))
		.leftJoin(
			productRequests,
			eq(productRequests.id, quoteSentEvents.productRequestId),
		)
		.where(
			or(
				inArray(leads.contactId, [...ids]),
				inArray(productRequests.contactId, [...ids]),
			),
		);
	for (const row of quotes) {
		const days =
			row.lead === null
				? (ctx.settings.product_quote_days ??
					LISTED_DEFAULTS.product_quote_days)
				: (ctx.settings.estimate_days ?? LISTED_DEFAULTS.estimate_days);
		const contact = row.of ?? row.by;
		if (contact !== null && !markPassed(ctx, row.sent.getTime(), days))
			out.add(contact);
	}
	return out;
}
