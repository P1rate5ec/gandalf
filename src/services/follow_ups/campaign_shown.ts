import { and, asc, eq, gt, inArray } from "drizzle-orm";
import {
	announcements,
	campaignRunMembers,
	campaignRuns,
	contacts,
	messageTemplates,
} from "../../db/schema.js";
import {
	holdsCardNumber,
	withoutCardNumbers,
} from "../../domain/delivery/card_address.js";
import { type DbOrTx, isUuid, type ServiceDeps } from "../deps.js";
import { RUN_LIFE_MS } from "./builders_campaigns.js";
import { sha256Hex } from "./drafts.js";

/*
 * What a prepared campaign would send and to whom, as it stands now, and one hash of all of it: the
 * announcement's words, each template's words, version and state, and every person in the audience.
 * The owner's answer carries the hash, and the run moves only while it is the same.
 */

/** The most that are read. */
export const MAX_CAMPAIGNS = 200;
const FIRST = 3;

export interface CampaignShown {
	readonly run_id: string;
	readonly trigger_id: string;
	readonly subject: string | null;
	readonly audience_count: number;
	readonly templates: readonly { channel: string; body: string }[];
	/** Three at most. */
	readonly first_names: readonly string[];
	readonly created_at: Date;
	readonly lapses_at: Date;
	readonly content_sha256: string;
}

type Run = typeof campaignRuns.$inferSelect;

interface Contents {
	readonly subject: string | null;
	readonly templates: readonly { channel: string; body: string }[];
	/** Who is in the audience, in the order of their ids. */
	readonly contact_ids: readonly string[];
	readonly sha256: string;
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

async function contentsOf(db: DbOrTx, run: Run): Promise<Contents> {
	const [announcement] =
		run.announcementId === null
			? []
			: await db
					.select({ id: announcements.id, subject: announcements.subject })
					.from(announcements)
					.where(eq(announcements.id, run.announcementId));
	const named = Object.entries(run.templates as Record<string, unknown>)
		.map(([channel, id]) => ({ channel, id: String(id) }))
		.sort((a, b) => byText(a.channel, b.channel));
	const ids = named.map((one) => one.id).filter(isUuid);
	const rows =
		ids.length === 0
			? []
			: await db
					.select()
					.from(messageTemplates)
					.where(inArray(messageTemplates.id, ids));
	const templates = named.map(({ channel, id }) => {
		const row = rows.find((one) => one.id === id);
		return {
			channel,
			id,
			version: row?.version ?? null,
			body: row?.body ?? null,
			status: row?.status ?? null,
		};
	});
	const members = await db
		.select({
			contact: campaignRunMembers.contactId,
			source: campaignRunMembers.sourceId,
			subject: campaignRunMembers.subjectId,
			occurrence: campaignRunMembers.occurrence,
		})
		.from(campaignRunMembers)
		.where(eq(campaignRunMembers.runId, run.id));
	members.sort(
		(a, b) =>
			byText(a.contact, b.contact) ||
			byText(a.occurrence, b.occurrence) ||
			byText(a.subject, b.subject) ||
			byText(a.source, b.source),
	);
	const subject = announcement?.subject ?? null;
	return {
		subject,
		templates: templates.map(({ channel, body }) => ({
			channel,
			body: body ?? "",
		})),
		contact_ids: [...new Set(members.map((m) => m.contact))],
		// Lists in a fixed order: one state of the records has one text.
		sha256: sha256Hex(
			JSON.stringify([
				run.id,
				run.triggerId,
				run.announcementId,
				subject,
				templates.map((t) => [t.channel, t.id, t.version, t.body, t.status]),
				run.audienceCount,
				members.map((m) => [m.contact, m.source, m.subject, m.occurrence]),
			]),
		),
	};
}

async function firstNames(
	db: DbOrTx,
	contact_ids: readonly string[],
): Promise<string[]> {
	const first = contact_ids.slice(0, FIRST);
	if (first.length === 0) return [];
	const rows = await db
		.select({ id: contacts.id, name: contacts.fullName })
		.from(contacts)
		.where(inArray(contacts.id, first));
	return first.map(
		(id) => rows.find((row) => row.id === id)?.name ?? "No name",
	);
}

/** A run's wording as it stands now, one per channel; undefined when there is no such run. */
export async function campaignWording(
	db: DbOrTx,
	run_id: string,
): Promise<CampaignShown["templates"] | undefined> {
	if (!isUuid(run_id)) return undefined;
	const [run] = await db
		.select()
		.from(campaignRuns)
		.where(eq(campaignRuns.id, run_id));
	return run === undefined ? undefined : (await contentsOf(db, run)).templates;
}

/** Prepared and not lapsed, oldest first. */
export async function listPreparedCampaigns(
	deps: ServiceDeps,
): Promise<CampaignShown[]> {
	const { db } = deps;
	const runs = await db
		.select()
		.from(campaignRuns)
		.where(
			and(
				eq(campaignRuns.status, "prepared"),
				gt(
					campaignRuns.createdAt,
					new Date(deps.clock.now().getTime() - RUN_LIFE_MS),
				),
			),
		)
		.orderBy(asc(campaignRuns.createdAt), asc(campaignRuns.id))
		.limit(MAX_CAMPAIGNS);
	const out: CampaignShown[] = [];
	for (const run of runs) {
		const { subject, templates, contact_ids, sha256 } = await contentsOf(
			db,
			run,
		);
		// Invariant 6: what the page shows has each card number as the mark; the hash covers the
		// words as stored.
		out.push({
			run_id: run.id,
			trigger_id: run.triggerId,
			subject: withoutCardNumbers(subject),
			// Who would be sent now, not the count stored when the run was prepared.
			audience_count: contact_ids.length,
			templates: templates.map((one) => ({
				channel: one.channel,
				body: withoutCardNumbers(one.body),
			})),
			first_names: (await firstNames(db, contact_ids)).map((name) =>
				withoutCardNumbers(name),
			),
			created_at: run.createdAt,
			lapses_at: new Date(run.createdAt.getTime() + RUN_LIFE_MS),
			content_sha256: sha256,
		});
	}
	return out;
}

/** The run's hash now; undefined when there is no such run. With a transaction, as it sees it. */
export async function campaignSha(
	db: DbOrTx,
	run_id: string,
): Promise<string | undefined> {
	if (!isUuid(run_id)) return undefined;
	const [run] = await db
		.select()
		.from(campaignRuns)
		.where(eq(campaignRuns.id, run_id));
	return run === undefined ? undefined : (await contentsOf(db, run)).sha256;
}

/** Its announcement or a template's words hold a card number (ruling (a)); with a transaction, as it sees it. */
export async function campaignHoldsCard(
	db: DbOrTx,
	run_id: string,
): Promise<boolean> {
	if (!isUuid(run_id)) return false;
	const [run] = await db
		.select()
		.from(campaignRuns)
		.where(eq(campaignRuns.id, run_id));
	if (run === undefined) return false;
	const { subject, templates } = await contentsOf(db, run);
	return [subject, ...templates.map((t) => t.body)].some((words) =>
		holdsCardNumber(null, words),
	);
}
