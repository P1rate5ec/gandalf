import { and, eq, gt, gte, inArray, or, sql } from "drizzle-orm";
import { followUpQueue, jobs, offerPolicies } from "../../db/schema.js";
import {
	type OfferKind,
	offerKindOf,
} from "../../domain/automations/run/runnable.js";
import {
	checkFollowUpOffer,
	followUpOfferWords,
} from "../../domain/pricing/follow_up_offer.js";
import { completedJobs } from "./builders_jobs.js";
import type { FollowUpContext } from "./context.js";
import {
	type Builder,
	DAY_MS,
	type Draft,
	derivedId,
	draft,
	firstReason,
	MAX_SOURCES,
	MINUTE_MS,
	recipientsOf,
	staleMs,
} from "./drafts.js";

/*
 * The referral request (15) and the repeat-customer offer (23). An amount comes only from
 * the active policy the owner approved.
 */

interface ActiveOffer {
	readonly kind: OfferKind;
	readonly version_id: string;
	readonly words: string | undefined;
	readonly approved_at: number;
}

/** The active policy of a kind; a stored amount the pricing rules refuse is no policy. */
async function activeOffer(
	ctx: FollowUpContext,
	trigger: "referral_after_job" | "repeat_customer_offer",
): Promise<ActiveOffer | undefined> {
	const kind = offerKindOf(trigger);
	if (kind === undefined) return undefined;
	const [row] = await ctx.deps.db
		.select()
		.from(offerPolicies)
		.where(
			and(eq(offerPolicies.kind, kind), eq(offerPolicies.status, "active")),
		);
	if (row === undefined || row.approvedAt === null) return undefined;
	const offer = checkFollowUpOffer({
		kind: row.kind,
		amount_minor: row.amountMinor,
		currency: row.currency,
	});
	if (!offer.ok) return undefined;
	return {
		kind,
		version_id: row.id,
		words: followUpOfferWords(offer.value),
		approved_at: row.approvedAt.getTime(),
	};
}

const offerOf = (offer: ActiveOffer | undefined): Draft["offer"] =>
	offer === undefined
		? null
		: { kind: offer.kind, version_id: offer.version_id };

export const referralAfterJob: Builder = {
	needs: ["referral_wait_minutes"],
	async drafts(ctx, source_id) {
		const wait = (ctx.settings.referral_wait_minutes ?? 0) * MINUTE_MS;
		const stale = staleMs(ctx);
		const rows = await completedJobs(
			ctx,
			source_id,
			and(gte(jobs.completedAt, new Date(ctx.now_ms - wait - stale))),
		);
		if (rows.length === 0) return [];
		const offer = await activeOffer(ctx, "referral_after_job");
		const reviews = await ctx.deps.db
			.select({ ref: followUpQueue.contactRef })
			.from(followUpQueue)
			.where(
				and(
					eq(followUpQueue.triggerId, "review_after_completion"),
					or(
						gt(followUpQueue.sentAt, new Date(ctx.now_ms - DAY_MS)),
						inArray(followUpQueue.state, ["queued", "leased"]),
					),
				),
			);
		const reviewed = new Set(reviews.map((row) => row.ref));
		return rows.map(({ job, at, recipient, moved_on }) =>
			draft({
				trigger: "referral_after_job",
				source_id: job.id,
				entity: "job",
				subject_id: job.id,
				occurrence: "referral",
				recipient,
				started_at: at,
				due_at: at + wait,
				latest_at: at + wait + stale,
				facts: { offer_amount: offer?.words },
				offer: offerOf(offer),
				excluded:
					moved_on ??
					firstReason([
						reviewed.has(recipient.ref),
						"review_request_within_a_day",
					]),
			}),
		);
	},
};

/** One offer per customer per latest job, and none within the owner's window. */
export const repeatCustomerOffer: Builder = {
	needs: ["repeat_customer_min_jobs", "repeat_offer_window_days"],
	async drafts(ctx, source_id) {
		const { db } = ctx.deps;
		const least = ctx.settings.repeat_customer_min_jobs ?? 2;
		const window = (ctx.settings.repeat_offer_window_days ?? 1) * DAY_MS;
		const regulars = await db
			.select({
				contact: jobs.contactId,
				last: sql<string>`max(${jobs.completedAt})`,
			})
			.from(jobs)
			.where(
				and(
					eq(jobs.status, "completed"),
					source_id === undefined ? undefined : eq(jobs.contactId, source_id),
				),
			)
			.groupBy(jobs.contactId)
			.having(sql`count(*) >= ${least}`)
			.limit(MAX_SOURCES);
		if (regulars.length === 0) return [];
		const offer = await activeOffer(ctx, "repeat_customer_offer");
		const people = await recipientsOf(
			ctx,
			regulars.map((row) => row.contact),
		);
		const earlier = await db
			.select({
				ref: followUpQueue.contactRef,
				subject: followUpQueue.subjectId,
			})
			.from(followUpQueue)
			.where(
				and(
					eq(followUpQueue.triggerId, "repeat_customer_offer"),
					inArray(followUpQueue.state, [
						"queued",
						"leased",
						"pending_approval",
						"sent",
					]),
					gt(followUpQueue.createdAt, new Date(ctx.now_ms - window)),
				),
			);
		return regulars.flatMap((row) => {
			const recipient = people.get(row.contact);
			if (recipient === undefined) return [];
			const last = new Date(row.last).getTime();
			const subject_id = derivedId("repeat", row.contact, String(last));
			const start = Math.max(last, offer?.approved_at ?? last);
			return [
				draft({
					trigger: "repeat_customer_offer",
					source_id: row.contact,
					entity: "contact",
					subject_id,
					occurrence: "repeat_offer",
					recipient,
					/* What they said before this offer existed was not an answer to it. */
					started_at: start,
					due_at: start,
					facts: { offer_amount: offer?.words },
					offer: offerOf(offer),
					excluded: firstReason([
						earlier.some(
							(e) => e.ref === recipient.ref && e.subject !== subject_id,
						),
						"offered_within_window",
					]),
				}),
			];
		});
	},
};
