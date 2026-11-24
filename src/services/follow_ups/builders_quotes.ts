import { and, eq, gte, inArray, isNotNull } from "drizzle-orm";
import {
	leads,
	productHolds,
	productRequests,
	products,
	quoteSentEvents,
} from "../../db/schema.js";
import {
	addDays,
	dateKey,
	localDate,
	localDayAfter,
	wordsForInstant,
} from "../../domain/automations/run/local_days.js";
import { LISTED_DEFAULTS } from "../../domain/automations/run/settings.js";
import type { FollowUpContext } from "./context.js";
import {
	type Builder,
	DAY_MS,
	type Draft,
	draft,
	firstReason,
	MAX_SOURCES,
	MINUTE_MS,
	recipientsOf,
	staleMs,
} from "./drafts.js";

/* Sent estimates (8), sent product quotes (27) and holds (12). */

interface Mark {
	readonly day: number;
	readonly due_at: number;
	readonly latest_at: number;
}

/**
 * The day marks after a quote was sent: the local day that is N days later, from the hour
 * it was sent, to the end of that local day. Undefined when the business has no zone.
 */
export function dayMarks(
	ctx: FollowUpContext,
	sent_at: number,
	days: readonly number[],
): Mark[] {
	const out: Mark[] = [];
	for (const day of [...new Set(days)].sort((a, b) => a - b)) {
		const local = localDayAfter(sent_at, day, ctx.timezone);
		if (local === undefined) return [];
		const due = Math.max(
			local.start,
			Math.min(sent_at + day * DAY_MS, local.end - 1000),
		);
		out.push({ day, due_at: due, latest_at: local.end - 1000 });
	}
	return out;
}

const longest = (days: readonly number[]) => Math.max(...days) + 2;

/** The owner's words for a date: never a time, never an amount. */
export function dateWords(
	ctx: FollowUpContext,
	ms: number,
): string | undefined {
	return wordsForInstant(ms, ctx.timezone)?.replace(/\s+at\s.*$/, "");
}

/** The latest recorded sending per lead or request: a new one starts its marks again. */
function latestBy<T extends { sentAt: Date }>(
	rows: readonly T[],
	of: (row: T) => string | null,
): Map<string, T> {
	const out = new Map<string, T>();
	for (const row of rows) {
		const id = of(row);
		if (id === null) continue;
		const held = out.get(id);
		if (held === undefined || row.sentAt > held.sentAt) out.set(id, row);
	}
	return out;
}

/** 8: a construction lead whose estimate was recorded as sent, on days 2, 5 and 10. */
export const estimateDays: Builder = {
	needs: [],
	async drafts(ctx, source_id) {
		const days = ctx.settings.estimate_days ?? LISTED_DEFAULTS.estimate_days;
		const sent = latestBy(
			await ctx.deps.db
				.select()
				.from(quoteSentEvents)
				.where(
					source_id === undefined
						? and(
								isNotNull(quoteSentEvents.leadId),
								gte(
									quoteSentEvents.sentAt,
									new Date(ctx.now_ms - longest(days) * DAY_MS),
								),
							)
						: eq(quoteSentEvents.leadId, source_id),
				)
				.limit(MAX_SOURCES),
			(row) => row.leadId,
		);
		if (sent.size === 0) return [];
		const rows = await ctx.deps.db
			.select()
			.from(leads)
			.where(inArray(leads.id, [...sent.keys()]));
		const people = await recipientsOf(
			ctx,
			rows.map((row) => row.contactId),
		);
		const out: Draft[] = [];
		for (const row of rows) {
			const event = sent.get(row.id);
			const recipient =
				row.contactId === null ? undefined : people.get(row.contactId);
			if (event === undefined || recipient === undefined) continue;
			const at = event.sentAt.getTime();
			for (const mark of dayMarks(ctx, at, days)) {
				if (source_id === undefined && !dueNow(ctx, mark)) continue;
				out.push(
					draft({
						trigger: "estimate_day_2_5_10",
						source_id: row.id,
						entity: "lead",
						subject_id: row.id,
						occurrence: `day-${mark.day}`,
						recipient,
						started_at: at,
						due_at: mark.due_at,
						latest_at: mark.latest_at,
						facts: { quote_sent_date: dateWords(ctx, at) },
						excluded: firstReason(
							[row.kind !== "construction", "not_a_construction_lead"],
							[row.status !== "quoted", "lead_not_quoted"],
						),
					}),
				);
			}
		}
		return out;
	},
};

const dueNow = (ctx: FollowUpContext, mark: Mark) =>
	mark.due_at <= ctx.now_ms && ctx.now_ms <= mark.latest_at;

/** 27: the same marks for a product quote that was recorded as sent. */
export const productQuoteDays: Builder = {
	needs: [],
	async drafts(ctx, source_id) {
		const days =
			ctx.settings.product_quote_days ?? LISTED_DEFAULTS.product_quote_days;
		const sent = latestBy(
			await ctx.deps.db
				.select()
				.from(quoteSentEvents)
				.where(
					source_id === undefined
						? and(
								isNotNull(quoteSentEvents.productRequestId),
								gte(
									quoteSentEvents.sentAt,
									new Date(ctx.now_ms - longest(days) * DAY_MS),
								),
							)
						: eq(quoteSentEvents.productRequestId, source_id),
				)
				.limit(MAX_SOURCES),
			(row) => row.productRequestId,
		);
		if (sent.size === 0) return [];
		const rows = await requestRows(ctx, [...sent.keys()]);
		const out: Draft[] = [];
		for (const { request, product, recipient } of rows) {
			const event = sent.get(request.id);
			if (event === undefined || recipient === undefined) continue;
			const at = event.sentAt.getTime();
			for (const mark of dayMarks(ctx, at, days)) {
				if (source_id === undefined && !dueNow(ctx, mark)) continue;
				out.push(
					draft({
						trigger: "product_quote_day_2_5_10",
						source_id: request.id,
						entity: "product request",
						subject_id: request.id,
						occurrence: `day-${mark.day}`,
						recipient,
						started_at: at,
						due_at: mark.due_at,
						latest_at: mark.latest_at,
						facts: {
							product_name: product,
							quote_sent_date: dateWords(ctx, at),
						},
						excluded: firstReason(
							[request.kind !== "quote", "not_a_quote"],
							[request.status !== "approved", "quote_not_open"],
						),
					}),
				);
			}
		}
		return out;
	},
};

async function requestRows(ctx: FollowUpContext, ids: readonly string[]) {
	const rows = await ctx.deps.db
		.select({ request: productRequests, product: products.name })
		.from(productRequests)
		.innerJoin(products, eq(products.id, productRequests.productId))
		.where(inArray(productRequests.id, [...ids]));
	const people = await recipientsOf(
		ctx,
		rows.map((row) => row.request.contactId),
	);
	return rows.map((row) => ({
		...row,
		recipient:
			row.request.contactId === null
				? undefined
				: people.get(row.request.contactId),
	}));
}

/** Approved holds and their recorded end, when they have one. */
async function holdRows(ctx: FollowUpContext, source_id: string | undefined) {
	const found = await ctx.deps.db
		.select({ id: productRequests.id, ends: productHolds.expiresAt })
		.from(productRequests)
		.leftJoin(
			productHolds,
			eq(productHolds.productRequestId, productRequests.id),
		)
		.where(
			source_id === undefined
				? and(
						eq(productRequests.kind, "hold"),
						eq(productRequests.status, "approved"),
					)
				: eq(productRequests.id, source_id),
		)
		.limit(MAX_SOURCES);
	if (found.length === 0) return [];
	const ends = new Map(found.map((row) => [row.id, row.ends]));
	const rows = await requestRows(
		ctx,
		found.map((row) => row.id),
	);
	return rows.map((row) => ({
		...row,
		ends: ends.get(row.request.id) ?? null,
	}));
}

/** 12: a hold with no end date, once, after the owner's wait. */
export const holdNotGoneAhead: Builder = {
	needs: ["hold_wait_minutes"],
	async drafts(ctx, source_id) {
		const wait = (ctx.settings.hold_wait_minutes ?? 0) * MINUTE_MS;
		return (await holdRows(ctx, source_id)).flatMap((row) => {
			if (row.recipient === undefined) return [];
			const approved = row.request.updatedAt.getTime();
			const due = approved + wait;
			if (source_id === undefined && (due > ctx.now_ms || row.ends !== null))
				return [];
			return [
				draft({
					trigger: "hold_not_gone_ahead",
					source_id: row.request.id,
					entity: "product request",
					subject_id: row.request.id,
					occurrence: "hold_open",
					recipient: row.recipient,
					started_at: approved,
					due_at: due,
					latest_at: due + staleMs(ctx),
					facts: { product_name: row.product },
					excluded: firstReason(
						[row.request.status !== "approved", "hold_not_open"],
						[row.ends !== null, "hold_has_an_end"],
					),
				}),
			];
		});
	},
};

/** 12: a hold whose end is near, once, before it ends. */
export const holdAboutToLapse: Builder = {
	needs: ["hold_notice_minutes"],
	async drafts(ctx, source_id) {
		const notice = (ctx.settings.hold_notice_minutes ?? 0) * MINUTE_MS;
		return (await holdRows(ctx, source_id)).flatMap((row) => {
			if (row.recipient === undefined || row.ends === null) return [];
			const ends = row.ends.getTime();
			const due = ends - notice;
			if (source_id === undefined && (due > ctx.now_ms || ends <= ctx.now_ms))
				return [];
			return [
				draft({
					trigger: "hold_about_to_lapse",
					source_id: row.request.id,
					entity: "product request",
					subject_id: row.request.id,
					occurrence: "hold_lapse",
					recipient: row.recipient,
					started_at: Math.min(row.request.updatedAt.getTime(), ctx.now_ms),
					due_at: due,
					latest_at: ends - 1000,
					facts: {
						product_name: row.product,
						hold_ends: wordsForInstant(ends, ctx.timezone),
					},
					excluded: firstReason([
						row.request.status !== "approved",
						"hold_not_open",
					]),
				}),
			];
		});
	},
};

/** A local date some days after an instant, as a key (sequence_tasks.ts). */
export function markPassed(
	ctx: FollowUpContext,
	sent_at: number,
	days: readonly number[],
): boolean {
	const from = localDate(sent_at, ctx.timezone);
	const today = localDate(ctx.now_ms, ctx.timezone);
	if (from === undefined || today === undefined) return false;
	return dateKey(addDays(from, Math.max(...days))) < dateKey(today);
}
