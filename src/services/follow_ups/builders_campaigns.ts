import { and, eq, gt, ne, or } from "drizzle-orm";
import { campaignRunMembers, campaignRuns } from "../../db/schema.js";
import type { CampaignTrigger } from "../../domain/automations/run/runnable.js";
import { isUuid } from "../deps.js";
import {
	type AudienceMember,
	audienceOf,
	CAMPAIGN_NEEDS,
} from "./audiences.js";
import {
	type Builder,
	DAY_MS,
	type Draft,
	draft,
	firstReason,
	recipientsOf,
} from "./drafts.js";

/*
 * 5, 7, 11, 23, 25 and 29: the members of the runs the owner prepared. A run that is not
 * approved, or whose approval ran out, reaches the engine as not approved and sends nothing.
 */

export const RUN_LIFE_MS = 7 * DAY_MS;

export function campaign(trigger: CampaignTrigger): Builder {
	return {
		needs: CAMPAIGN_NEEDS[trigger],
		async drafts(ctx, source_id) {
			if (source_id !== undefined && !isUuid(source_id)) return [];
			const current = and(
				ne(campaignRuns.status, "cancelled"),
				or(
					gt(campaignRuns.expiresAt, ctx.now),
					and(
						eq(campaignRuns.status, "prepared"),
						gt(campaignRuns.createdAt, new Date(ctx.now_ms - RUN_LIFE_MS)),
					),
				),
			);
			const rows = await ctx.deps.db
				.select({ member: campaignRunMembers, run: campaignRuns })
				.from(campaignRunMembers)
				.innerJoin(campaignRuns, eq(campaignRuns.id, campaignRunMembers.runId))
				.where(
					and(
						eq(campaignRuns.triggerId, trigger),
						source_id === undefined
							? current
							: eq(campaignRunMembers.id, source_id),
					),
				);
			const people = await recipientsOf(
				ctx,
				rows.map((row) => row.member.contactId),
			);
			const audiences = new Map<string, AudienceMember[]>();
			const out: Draft[] = [];
			for (const { member, run } of rows) {
				const recipient = people.get(member.contactId);
				if (recipient === undefined) continue;
				let audience = audiences.get(run.id);
				if (audience === undefined) {
					audience = await audienceOf(ctx, {
						trigger,
						as_of: run.createdAt.getTime(),
						announcement_id: run.announcementId,
						...(source_id === undefined
							? {}
							: { contact_id: member.contactId }),
					});
					audiences.set(run.id, audience);
				}
				const now = audience.find(
					(one) =>
						one.subject_id === member.subjectId &&
						one.occurrence === member.occurrence,
				);
				const ends = run.expiresAt?.getTime();
				const started = run.createdAt.getTime();
				out.push(
					draft({
						trigger,
						source_id: member.id,
						entity: now?.entity ?? "contact",
						subject_id: member.subjectId,
						occurrence: member.occurrence,
						recipient,
						started_at: started,
						due_at: run.approvedAt?.getTime() ?? started,
						latest_at: ends ?? started + RUN_LIFE_MS,
						facts: now?.facts ?? {},
						excluded: firstReason([
							now === undefined,
							"no_longer_in_the_audience",
						]),
						run: {
							id: run.id,
							approved:
								run.status === "approved" &&
								ends !== undefined &&
								ends > ctx.now_ms,
							templates: run.templates as Record<string, string>,
						},
					}),
				);
			}
			return out;
		},
	};
}
