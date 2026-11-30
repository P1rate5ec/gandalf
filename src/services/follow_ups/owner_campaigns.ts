import { eq, inArray } from "drizzle-orm";
import {
	announcements,
	campaignRunMembers,
	campaignRuns,
	followUpQueue,
} from "../../db/schema.js";
import { keyOf } from "../../domain/automations/engine/idempotency.js";
import { isCampaignTrigger } from "../../domain/automations/run/runnable.js";
import { statesMoney } from "../../domain/automations/run/templates.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";
import { audienceOf, CAMPAIGN_NEEDS } from "./audiences.js";
import { RUN_LIFE_MS } from "./builders_campaigns.js";
import { campaignHoldsCard, campaignSha } from "./campaign_shown.js";
import { channelsOf, loadContext, templateFor } from "./context.js";
import { MAX_SOURCES } from "./drafts.js";
import {
	auditOwner,
	done,
	OWNER,
	type OwnerResult,
	refuse,
	SEEN_CHANGED,
} from "./owner_common.js";

/*
 * Campaign runs (E-05): the owner prepares an audience, sees its size and wording, and
 * approves that run or cancels it. An approval covers the templates it showed, for 7 days. An
 * answer that carries a hash (campaign_shown.ts) covers exactly what was shown, and only a run that
 * still waits for one.
 */

const MAX_SUBJECT = 120;

/** The plain subject an announcement states. An amount or an offer is refused (E-06). */
export async function addAnnouncement(
	deps: ServiceDeps,
	input: { subject: string },
): Promise<OwnerResult<{ announcement_id: string }>> {
	const subject = input.subject.trim();
	if (
		subject === "" ||
		subject.length > MAX_SUBJECT ||
		/[{}\p{Cc}]/u.test(subject)
	)
		return refuse("invalid_input", "Give a subject of one short line.");
	if (statesMoney(subject))
		return refuse("invalid_input", "An announcement states no price or offer.");
	return inTransaction(deps, async (tx, txDeps) => {
		const announcement_id = txDeps.ids.uuid();
		await tx.insert(announcements).values({
			id: announcement_id,
			subject,
			createdBy: OWNER,
			createdAt: deps.clock.now(),
		});
		await auditOwner(
			tx,
			deps,
			"follow_up_announcement_added",
			"announcement",
			announcement_id,
		);
		return done({ announcement_id });
	});
}

export async function prepareCampaignRun(
	deps: ServiceDeps,
	input: { trigger_id: string; announcement_id?: string },
): Promise<OwnerResult<{ run_id: string; audience_count: number }>> {
	const { trigger_id } = input;
	if (!isCampaignTrigger(trigger_id))
		return refuse("not_found", "There is no campaign of that name.");
	const announcement_id = input.announcement_id ?? null;
	if ((trigger_id === "announcement_run") !== (announcement_id !== null))
		return refuse("invalid_input", "An announcement run names one; no other.");
	if (announcement_id !== null && !isUuid(announcement_id))
		return refuse("not_found", "There is no such announcement.");
	const now = deps.clock.now();
	const ctx = await loadContext(deps, now);
	const unset = CAMPAIGN_NEEDS[trigger_id].filter(
		(key) => ctx.settings[key] === undefined,
	);
	if (unset.length > 0)
		return refuse("not_allowed", `Not set: ${unset.join(", ")}.`);
	const templates: Record<string, string> = {};
	for (const channel of channelsOf(trigger_id)) {
		const template = templateFor(ctx, trigger_id, channel);
		if (template !== undefined) templates[channel] = template.id;
	}
	if (Object.keys(templates).length === 0)
		return refuse("not_allowed", "No wording is approved for it.");
	const found = await audienceOf(ctx, {
		trigger: trigger_id,
		as_of: ctx.now_ms,
		announcement_id,
	});
	const keyed = found.map((member) => ({
		member,
		key: keyOf({
			trigger_id,
			contact_id: member.contact_id,
			subject_id: member.subject_id,
			occurrence: member.occurrence,
		}),
	}));
	const keys = keyed.map((one) => one.key);
	const known =
		keys.length === 0
			? []
			: await deps.db
					.select({ key: followUpQueue.idempotencyKey })
					.from(followUpQueue)
					.where(inArray(followUpQueue.idempotencyKey, keys));
	const had = new Set(known.map((row) => row.key));
	const members = keyed
		.filter((one) => !had.has(one.key))
		.map((one) => one.member);
	if (members.length === 0)
		return refuse("not_allowed", "Nobody is in the audience today.");
	if (members.length > MAX_SOURCES)
		return refuse("not_allowed", `More than ${MAX_SOURCES} people are in it.`);
	return inTransaction(deps, async (tx, txDeps) => {
		const run_id = txDeps.ids.uuid();
		const audience_count = members.length;
		await tx.insert(campaignRuns).values({
			id: run_id,
			triggerId: trigger_id,
			announcementId: announcement_id,
			audienceCount: audience_count,
			templates,
			createdAt: now,
		});
		await tx.insert(campaignRunMembers).values(
			members.map((member) => ({
				id: txDeps.ids.uuid(),
				runId: run_id,
				contactId: member.contact_id,
				sourceId: member.source_id,
				subjectId: member.subject_id,
				occurrence: member.occurrence,
			})),
		);
		await auditOwner(
			tx,
			deps,
			"campaign_run_prepared",
			"campaign_run",
			run_id,
			{ trigger_id, audience_count },
		);
		return done({ run_id, audience_count });
	});
}

const CAMPAIGN_CARD =
	"Its words hold a card number, so it cannot be approved: cancel it and prepare it again with other words.";

async function moveRun(
	deps: ServiceDeps,
	{
		run_id,
		content_sha256,
		approved_only,
		started_too,
	}: {
		run_id: string;
		content_sha256?: string;
		approved_only?: true;
		started_too?: true;
	},
	to: "approved" | "cancelled",
): Promise<OwnerResult<{ run_id: string }>> {
	if (!isUuid(run_id)) return refuse("not_found", "There is no such run.");
	const now = deps.clock.now();
	return inTransaction(deps, async (tx) => {
		const [run] = await tx
			.select()
			.from(campaignRuns)
			.where(eq(campaignRuns.id, run_id))
			.for("update");
		if (run === undefined) return refuse("not_found", "There is no such run.");
		if (
			run.status === "cancelled" ||
			((to === "approved" ||
				(content_sha256 !== undefined && started_too !== true)) &&
				run.status !== "prepared")
		)
			return refuse("invalid_transition", `The run is already ${run.status}.`);
		// A run still waiting for its yes is answered only on /approvals, with its hash.
		if (approved_only === true && run.status !== "approved")
			return refuse(
				"invalid_transition",
				"The run is still waiting for its yes: answer it on the approvals page.",
			);
		if (
			to === "approved" &&
			run.createdAt.getTime() + RUN_LIFE_MS <= now.getTime()
		)
			return refuse("not_allowed", "The run is too old: prepare it again.");
		if (
			content_sha256 !== undefined &&
			content_sha256 !== (await campaignSha(tx, run_id))
		)
			return refuse("not_allowed", SEEN_CHANGED.campaign);
		if (to === "approved" && (await campaignHoldsCard(tx, run_id)))
			return refuse("not_allowed", CAMPAIGN_CARD);
		await tx
			.update(campaignRuns)
			.set(
				to === "cancelled"
					? { status: to }
					: {
							status: to,
							approvedBy: OWNER,
							approvedAt: now,
							expiresAt: new Date(now.getTime() + RUN_LIFE_MS),
						},
			)
			.where(eq(campaignRuns.id, run_id));
		await auditOwner(tx, deps, `campaign_run_${to}`, "campaign_run", run_id, {
			trigger_id: run.triggerId,
			audience_count: run.audienceCount,
		});
		return done({ run_id });
	});
}

export const approveCampaignRun = (
	deps: ServiceDeps,
	input: { run_id: string; content_sha256?: string },
) => moveRun(deps, input, "approved");

/**
 * approved_only: the follow-up page's cancel, which may stop only a run that already has its yes.
 * started_too: the assistant's cancel, bound to the hash, which may also stop a run that has its yes.
 */
export const cancelCampaignRun = (
	deps: ServiceDeps,
	input: {
		run_id: string;
		content_sha256?: string;
		approved_only?: true;
		started_too?: true;
	},
) => moveRun(deps, input, "cancelled");
