import { and, asc, desc, eq, inArray, isNotNull, lte } from "drizzle-orm";
import {
	appointments,
	calls,
	campaignRuns,
	complaints,
	contacts,
	followUpOutbox,
	followUpQueue,
	followUpSettings,
	jobs,
	leads,
	messageTemplates,
	offerPolicies,
	productRequests,
	products,
} from "../../db/schema.js";
import {
	SETTING_KEYS,
	settingsFromRows,
} from "../../domain/automations/run/settings.js";
import {
	maskEmailField,
	maskPhoneField,
} from "../../domain/safety/mask_contact_data.js";
import { isUuid, type ServiceDeps } from "../deps.js";
import { bodyOf } from "./assemble.js";
import { loadContext } from "./context.js";
import { outboxIdsOf } from "./outbox_ids.js";
import { type PreviewReport, previewFollowUps } from "./preview.js";
import { rebuild } from "./run.js";

/*
 * What the owner's follow-up pages show. Reads only; every list is bounded; addresses are
 * masked. Message text is shown to the owner, behind his login, and nowhere else.
 */

const LIMIT = 100;
const SHORT = 50;

export const masked = (channel: string, address: string): string =>
	(channel === "sms" ? maskPhoneField(address) : maskEmailField(address)) ??
	"****";

export interface OutboxRow {
	readonly id: string;
	readonly trigger_id: string;
	readonly function_number: number | null;
	readonly channel: string;
	readonly to: string;
	readonly at: Date;
	readonly body: string;
}

export async function listOutbox(deps: ServiceDeps): Promise<OutboxRow[]> {
	const rows = await deps.db
		.select({ box: followUpOutbox, number: followUpQueue.functionNumber })
		.from(followUpOutbox)
		.innerJoin(followUpQueue, eq(followUpQueue.id, followUpOutbox.queueId))
		.orderBy(desc(followUpOutbox.deliveredAt), desc(followUpOutbox.id))
		.limit(LIMIT);
	return rows.map(({ box, number }) => ({
		id: box.id,
		trigger_id: box.triggerId,
		function_number: number,
		channel: box.channel,
		to: masked(box.channel, box.toAddress),
		at: box.deliveredAt,
		body: box.body,
	}));
}

/** One simulated message with its text; undefined when there is none of that id. */
export async function getOutboxMessage(
	deps: ServiceDeps,
	id: string,
): Promise<(OutboxRow & { contact_id: string | null }) | undefined> {
	if (!isUuid(id)) return undefined;
	const [row] = await deps.db
		.select({ box: followUpOutbox, number: followUpQueue.functionNumber })
		.from(followUpOutbox)
		.innerJoin(followUpQueue, eq(followUpQueue.id, followUpOutbox.queueId))
		.where(eq(followUpOutbox.id, id));
	if (row === undefined) return undefined;
	const { box, number } = row;
	return {
		id: box.id,
		trigger_id: box.triggerId,
		function_number: number,
		channel: box.channel,
		to: masked(box.channel, box.toAddress),
		at: box.deliveredAt,
		body: box.body,
		contact_id: box.contactId,
	};
}

export interface FollowUpsView {
	readonly preview: PreviewReport;
	readonly settings: readonly { key: string; value: string | null }[];
	readonly templates: readonly {
		id: string;
		trigger_id: string;
		channel: string;
		version: number;
		status: string;
		body: string;
	}[];
	readonly runs: readonly {
		id: string;
		trigger_id: string;
		status: string;
		audience: number;
		expires_at: Date | null;
	}[];
	readonly waiting: readonly {
		id: string;
		trigger_id: string;
		to: string;
		body: string | null;
		payload_sha256: string | null;
	}[];
	readonly policies: readonly {
		id: string;
		kind: string;
		version: number;
		status: string;
		amount_minor: number | null;
		currency: string | null;
	}[];
	readonly queue: readonly {
		id: string;
		trigger_id: string;
		function_number: number | null;
		to: string;
		state: string;
		/** The message it made, where it made one. */
		outbox_id: string | null;
		reason: string | null;
		due_at: Date;
	}[];
	readonly outbox: readonly OutboxRow[];
	readonly jobs: readonly {
		id: string;
		contact: string | null;
		service: string | null;
		status: string;
	}[];
	readonly leads: readonly {
		id: string;
		contact: string | null;
		status: string;
	}[];
	readonly quotes: readonly {
		id: string;
		product: string;
		kind: string;
		status: string;
	}[];
	readonly visits: readonly {
		id: string;
		contact: string | null;
		starts_at: Date;
	}[];
	readonly urgent: readonly { id: string; at: Date }[];
	readonly complaints: readonly { id: string; contact: string | null }[];
}

export async function followUpsView(
	base: ServiceDeps,
	options: { readonly now: Date },
): Promise<FollowUpsView> {
	const deps: ServiceDeps = { ...base, clock: { now: () => options.now } };
	const { db } = deps;
	const ctx = await loadContext(deps, options.now);
	const stored = settingsFromRows(await db.select().from(followUpSettings));
	const waitingRows = await db
		.select()
		.from(followUpQueue)
		.where(eq(followUpQueue.state, "pending_approval"))
		.orderBy(asc(followUpQueue.createdAt))
		.limit(SHORT);
	const waiting = [];
	for (const row of waitingRows) {
		const built = await rebuild(ctx, row);
		const template = built?.to.template;
		waiting.push({
			id: row.id,
			trigger_id: row.triggerId,
			to: masked(row.channel, row.address),
			body:
				built === undefined || template === undefined
					? null
					: (bodyOf(ctx, built.draft, template) ?? null),
			payload_sha256: row.payloadSha256,
		});
	}
	const queueRows = await db
		.select()
		.from(followUpQueue)
		.orderBy(desc(followUpQueue.updatedAt))
		.limit(LIMIT);
	const made = await outboxIdsOf(
		deps,
		queueRows.filter((row) => row.state === "sent").map((row) => row.id),
	);
	const requests = await db
		.select({
			id: productRequests.id,
			product: products.name,
			kind: productRequests.kind,
			status: productRequests.status,
		})
		.from(productRequests)
		.innerJoin(products, eq(products.id, productRequests.productId))
		.where(eq(productRequests.status, "approved"))
		.orderBy(desc(productRequests.updatedAt))
		.limit(SHORT);
	return {
		preview: await previewFollowUps(deps, {
			now: options.now,
			max_entries: LIMIT,
		}),
		settings: SETTING_KEYS.map((key) => ({
			key,
			value: stored[key] === undefined ? null : JSON.stringify(stored[key]),
		})),
		templates: await db
			.select({
				id: messageTemplates.id,
				trigger_id: messageTemplates.triggerId,
				channel: messageTemplates.channel,
				version: messageTemplates.version,
				status: messageTemplates.status,
				body: messageTemplates.body,
			})
			.from(messageTemplates)
			.where(inArray(messageTemplates.status, ["draft", "approved"]))
			.orderBy(asc(messageTemplates.triggerId), desc(messageTemplates.version))
			.limit(LIMIT),
		runs: await db
			.select({
				id: campaignRuns.id,
				trigger_id: campaignRuns.triggerId,
				status: campaignRuns.status,
				audience: campaignRuns.audienceCount,
				expires_at: campaignRuns.expiresAt,
			})
			.from(campaignRuns)
			.orderBy(desc(campaignRuns.createdAt))
			.limit(SHORT),
		waiting,
		policies: await db
			.select({
				id: offerPolicies.id,
				kind: offerPolicies.kind,
				version: offerPolicies.version,
				status: offerPolicies.status,
				amount_minor: offerPolicies.amountMinor,
				currency: offerPolicies.currency,
			})
			.from(offerPolicies)
			.orderBy(desc(offerPolicies.createdAt))
			.limit(SHORT),
		queue: queueRows.map((row) => ({
			id: row.id,
			trigger_id: row.triggerId,
			function_number: row.functionNumber,
			to: masked(row.channel, row.address),
			state: row.state,
			outbox_id: made.get(row.id) ?? null,
			reason: row.closedReason ?? row.lastErrorCode,
			due_at: row.dueAt,
		})),
		outbox: await listOutbox(deps),
		jobs: await db
			.select({
				id: jobs.id,
				contact: contacts.fullName,
				service: jobs.serviceId,
				status: jobs.status,
			})
			.from(jobs)
			.innerJoin(contacts, eq(contacts.id, jobs.contactId))
			.where(inArray(jobs.status, ["scheduled", "in_progress"]))
			.orderBy(desc(jobs.createdAt))
			.limit(SHORT),
		leads: await db
			.select({
				id: leads.id,
				contact: contacts.fullName,
				status: leads.status,
			})
			.from(leads)
			.leftJoin(contacts, eq(contacts.id, leads.contactId))
			.where(
				and(
					eq(leads.kind, "construction"),
					inArray(leads.status, [
						"contacted",
						"qualified",
						"estimate_scheduled",
						"quoted",
					]),
				),
			)
			.orderBy(desc(leads.updatedAt))
			.limit(SHORT),
		quotes: requests,
		visits: await db
			.select({
				id: appointments.id,
				contact: contacts.fullName,
				starts_at: appointments.startsAt,
			})
			.from(appointments)
			.innerJoin(contacts, eq(contacts.id, appointments.contactId))
			.where(
				and(
					eq(appointments.status, "booked"),
					lte(appointments.startsAt, options.now),
				),
			)
			.orderBy(desc(appointments.startsAt))
			.limit(SHORT),
		urgent: await db
			.select({ id: calls.id, at: calls.startedAt })
			.from(calls)
			.where(and(eq(calls.urgent, true), isNotNull(calls.startedAt)))
			.orderBy(desc(calls.startedAt))
			.limit(10),
		complaints: await db
			.select({ id: complaints.id, contact: contacts.fullName })
			.from(complaints)
			.innerJoin(contacts, eq(contacts.id, complaints.contactId))
			.where(eq(complaints.status, "open"))
			.orderBy(desc(complaints.openedAt))
			.limit(SHORT),
	};
}
