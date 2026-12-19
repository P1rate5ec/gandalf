import {
	and,
	asc,
	count,
	desc,
	eq,
	gte,
	inArray,
	isNotNull,
	isNull,
	lt,
	sql,
} from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import {
	appointments,
	calls,
	carrierDeliveries,
	contacts,
	estimates,
	followUpOutbox,
	inboundMessages,
	invoices,
	jobEvents,
	jobSites,
	jobs,
	leads,
	outboundMessages,
	productRequests,
} from "../../db/schema.js";
import { localDayAfter } from "../../domain/automations/run/local_days.js";
import { followUpKey, outboundKey } from "../delivery/shown.js";
import { isUuid, type ServiceDeps } from "../deps.js";
import { listInvoices, OWED } from "../office/invoices.js";

/*
 * OWNER ONLY. The reads the phone API needs that no one existing function gives: one thread per
 * contact across calls and messages, today's visits and counts, and a job with its address and
 * history. Reads only; rows as stored (UTC instants, minor units). The phone API redacts card
 * numbers in every text before it leaves (src/owner/phone_api/shapes.ts).
 */

const SCAN = 300;

export type ThreadChannel = "call" | "sms" | "whatsapp" | "email" | "web_chat";
export type ItemState =
	| "draft"
	| "awaiting_approval"
	| "sent"
	| "simulated"
	| "failed";

export interface ThreadEntry {
	readonly id: string;
	readonly contact_id: string;
	readonly channel: ThreadChannel;
	readonly direction: "in" | "out" | "note";
	readonly text: string;
	readonly at: Date;
	readonly state?: ItemState;
}

const channelOf = (value: string): ThreadChannel =>
	value === "sms" || value === "whatsapp" || value === "email" ? value : "sms";

/** Real delivery only: a record the provider took (sent, delivered) or refused. */
function deliveredState(
	found: ReadonlyMap<string, string>,
	key: string,
): ItemState | undefined {
	const state = found.get(key);
	if (state === "sent" || state === "delivered") return "sent";
	if (state === "failed" || state === "undelivered") return "failed";
	return undefined;
}

async function deliveryStates(
	deps: ServiceDeps,
	keys: readonly string[],
): Promise<Map<string, string>> {
	if (keys.length === 0) return new Map();
	const rows = await deps.db
		.select({
			key: carrierDeliveries.idempotencyKey,
			state: carrierDeliveries.state,
		})
		.from(carrierDeliveries)
		.where(inArray(carrierDeliveries.idempotencyKey, [...keys]));
	return new Map(rows.map((row) => [row.key, row.state]));
}

/** Every entry of the contacts given (or of anyone, newest first), each source bounded. */
async function entries(
	deps: ServiceDeps,
	contact_id?: string,
): Promise<ThreadEntry[]> {
	const { db } = deps;
	const of = (column: PgColumn) =>
		contact_id === undefined ? isNotNull(column) : eq(column, contact_id);
	const [callRows, inRows, outRows, boxRows] = await Promise.all([
		db
			.select({
				id: calls.id,
				contact_id: calls.contactId,
				direction: calls.direction,
				summary: calls.summary,
				urgent: calls.urgent,
				at: calls.startedAt,
			})
			.from(calls)
			.where(of(calls.contactId))
			.orderBy(desc(calls.startedAt))
			.limit(SCAN),
		db
			.select({
				id: inboundMessages.id,
				contact_id: inboundMessages.contactId,
				channel: inboundMessages.channel,
				body: inboundMessages.body,
				at: inboundMessages.receivedAt,
			})
			.from(inboundMessages)
			.where(of(inboundMessages.contactId))
			.orderBy(desc(inboundMessages.receivedAt))
			.limit(SCAN),
		db
			.select({
				id: outboundMessages.id,
				contact_id: outboundMessages.contactId,
				channel: outboundMessages.channel,
				body: outboundMessages.body,
				status: outboundMessages.status,
				at: outboundMessages.createdAt,
			})
			.from(outboundMessages)
			.where(of(outboundMessages.contactId))
			.orderBy(desc(outboundMessages.createdAt))
			.limit(SCAN),
		db
			.select({
				id: followUpOutbox.id,
				contact_id: followUpOutbox.contactId,
				channel: followUpOutbox.channel,
				body: followUpOutbox.body,
				at: followUpOutbox.deliveredAt,
			})
			.from(followUpOutbox)
			.where(of(followUpOutbox.contactId))
			.orderBy(desc(followUpOutbox.deliveredAt))
			.limit(SCAN),
	]);
	const found = await deliveryStates(deps, [
		...outRows.map((row) => outboundKey(row.id)),
		...boxRows.map((row) => followUpKey(row.id)),
	]);
	const out: ThreadEntry[] = [];
	for (const row of callRows)
		if (row.contact_id !== null)
			out.push({
				id: row.id,
				contact_id: row.contact_id,
				channel: "call",
				direction: row.direction === "outbound" ? "out" : "in",
				text:
					(row.urgent ? "Urgent call. " : "") +
					(row.summary ??
						(row.direction === "outbound" ? "Call out." : "Call in.")),
				at: row.at,
			});
	for (const row of inRows)
		if (row.contact_id !== null)
			out.push({
				id: row.id,
				contact_id: row.contact_id,
				channel: channelOf(row.channel),
				direction: "in",
				text: row.body,
				at: row.at,
			});
	for (const row of outRows)
		if (row.contact_id !== null) {
			const real = deliveredState(found, outboundKey(row.id));
			out.push({
				id: row.id,
				contact_id: row.contact_id,
				channel: channelOf(row.channel),
				direction: "out",
				text: row.body,
				at: row.at,
				state:
					row.status === "pending_approval"
						? "awaiting_approval"
						: row.status === "failed" || row.status === "cancelled"
							? "failed"
							: // Approved, or marked sent: "sent" only on a real delivery record.
								(real ?? "simulated"),
			});
		}
	for (const row of boxRows)
		if (row.contact_id !== null)
			out.push({
				id: row.id,
				contact_id: row.contact_id,
				channel: channelOf(row.channel),
				direction: "out",
				text: row.body,
				at: row.at,
				state: deliveredState(found, followUpKey(row.id)) ?? "simulated",
			});
	return out.sort(
		(a, b) => b.at.getTime() - a.at.getTime() || (a.id < b.id ? 1 : -1),
	);
}

export interface ThreadHead {
	readonly contact_id: string;
	readonly name: string | null;
	readonly phone: string | null;
	readonly last: ThreadEntry;
	/** The last word is the customer's, and nothing went back after it. */
	readonly needs_reply: boolean;
}

/** One line per contact, the newest activity first. */
export async function inboxThreads(
	deps: ServiceDeps,
	limit = 100,
): Promise<ThreadHead[]> {
	const all = await entries(deps);
	const latest = new Map<string, ThreadEntry>();
	for (const entry of all)
		if (!latest.has(entry.contact_id)) latest.set(entry.contact_id, entry);
	const ids = [...latest.keys()].slice(0, limit);
	if (ids.length === 0) return [];
	const people = await deps.db
		.select({
			id: contacts.id,
			name: contacts.fullName,
			phone: contacts.phoneE164,
			deleted: contacts.deletedAt,
		})
		.from(contacts)
		.where(inArray(contacts.id, ids));
	const byId = new Map(people.map((p) => [p.id, p]));
	return ids.flatMap((id) => {
		const person = byId.get(id);
		const last = latest.get(id);
		if (person === undefined || person.deleted !== null || last === undefined)
			return [];
		return [
			{
				contact_id: id,
				name: person.name,
				phone: person.phone,
				last,
				needs_reply: last.direction === "in",
			},
		];
	});
}

export interface ThreadRead {
	readonly contact: {
		readonly id: string;
		readonly name: string | null;
		readonly phone: string | null;
		readonly email: string | null;
		readonly address: string | null;
		readonly notes: string | null;
	};
	readonly items: readonly ThreadEntry[];
}

/** A contact's whole thread, oldest first; undefined for no such (or an erased) contact. */
export async function contactThread(
	deps: ServiceDeps,
	contact_id: string,
): Promise<ThreadRead | undefined> {
	if (!isUuid(contact_id)) return undefined;
	const [person] = await deps.db
		.select()
		.from(contacts)
		.where(eq(contacts.id, contact_id));
	if (person === undefined || person.deletedAt !== null) return undefined;
	const [site] = await deps.db
		.select({ address: jobSites.addressText })
		.from(jobSites)
		.where(eq(jobSites.contactId, contact_id))
		.orderBy(desc(jobSites.createdAt))
		.limit(1);
	return {
		contact: {
			id: person.id,
			name: person.fullName,
			phone: person.phoneE164,
			email: person.email,
			address: site?.address ?? null,
			notes: person.notes,
		},
		items: (await entries(deps, contact_id)).reverse(),
	};
}

export interface DayVisit {
	readonly id: string;
	readonly contact_id: string;
	readonly contact: string | null;
	readonly purpose: string | null;
	readonly status: string;
	readonly starts_at: Date;
	readonly address: string | null;
}

export interface DayCounts {
	readonly calls_today: number;
	readonly new_leads: number;
	readonly unpaid_invoices: number;
}

/** Today in the business's zone; undefined when the zone is not valid. */
export function businessDay(
	deps: ServiceDeps,
	offset = 0,
): { start: Date; end: Date } | undefined {
	const zone = deps.config.locale.timezone ?? "UTC";
	const day = localDayAfter(deps.clock.now().getTime(), offset, zone);
	return day === undefined
		? undefined
		: { start: new Date(day.start), end: new Date(day.end) };
}

/** Booked visits between the two instants, soonest first, with the contact's latest address. */
export async function visitsBetween(
	deps: ServiceDeps,
	from: Date,
	to: Date,
	limit = 200,
): Promise<DayVisit[]> {
	const rows = await deps.db
		.select({
			id: appointments.id,
			contact_id: appointments.contactId,
			contact: contacts.fullName,
			purpose: appointments.purpose,
			status: appointments.status,
			starts_at: appointments.startsAt,
			address: sql<
				string | null
			>`(select js.address_text from job_sites js where js.contact_id = ${appointments.contactId} order by js.created_at desc limit 1)`,
		})
		.from(appointments)
		.innerJoin(contacts, eq(contacts.id, appointments.contactId))
		.where(and(gte(appointments.startsAt, from), lt(appointments.startsAt, to)))
		.orderBy(asc(appointments.startsAt), asc(appointments.id))
		.limit(limit);
	return rows;
}

export async function dayCounts(
	deps: ServiceDeps,
	day: { start: Date; end: Date },
): Promise<DayCounts> {
	const n = async (rows: Promise<{ n: number }[]>) => (await rows)[0]?.n ?? 0;
	const [calls_today, new_leads, unpaid_invoices] = await Promise.all([
		n(
			deps.db
				.select({ n: count() })
				.from(calls)
				.where(
					and(gte(calls.startedAt, day.start), lt(calls.startedAt, day.end)),
				),
		),
		n(
			deps.db
				.select({ n: count() })
				.from(leads)
				.where(
					and(gte(leads.createdAt, day.start), lt(leads.createdAt, day.end)),
				),
		),
		n(
			deps.db
				.select({ n: count() })
				.from(invoices)
				.where(inArray(invoices.state, ["issued", "part_paid"])),
		),
	]);
	return { calls_today, new_leads, unpaid_invoices };
}

export interface JobRead {
	readonly id: string;
	readonly contact_id: string;
	readonly contact: string | null;
	readonly status: string;
	readonly service_id: string | null;
	readonly title: string | null;
	readonly address: string | null;
	readonly next_date: Date | null;
	readonly value: { minor: number; currency: string } | null;
	readonly events: readonly { kind: string; at: Date }[];
}

/** Jobs as the phone shows them; one when `id` is given. */
export async function jobReads(
	deps: ServiceDeps,
	options: { id?: string; contact_id?: string; open_only?: boolean } = {},
): Promise<JobRead[]> {
	if (options.id !== undefined && !isUuid(options.id)) return [];
	if (options.contact_id !== undefined && !isUuid(options.contact_id))
		return [];
	const now = deps.clock.now();
	const where = and(
		options.id === undefined ? undefined : eq(jobs.id, options.id),
		options.contact_id === undefined
			? undefined
			: eq(jobs.contactId, options.contact_id),
		options.open_only === true
			? inArray(jobs.status, ["scheduled", "in_progress"])
			: undefined,
	);
	const rows = await deps.db
		.select({
			job: jobs,
			name: contacts.fullName,
			address: jobSites.addressText,
		})
		.from(jobs)
		.innerJoin(contacts, eq(contacts.id, jobs.contactId))
		.leftJoin(jobSites, eq(jobSites.id, jobs.jobSiteId))
		.where(where)
		.orderBy(desc(jobs.createdAt), desc(jobs.id))
		.limit(200);
	if (rows.length === 0) return [];
	const ids = rows.map((row) => row.job.id);
	const contactIds = [...new Set(rows.map((row) => row.job.contactId))];
	const [opened, events, visits] = await Promise.all([
		deps.db.select().from(estimates).where(inArray(estimates.jobId, ids)),
		options.id === undefined
			? Promise.resolve([] as (typeof jobEvents.$inferSelect)[])
			: deps.db
					.select()
					.from(jobEvents)
					.where(eq(jobEvents.jobId, options.id))
					.orderBy(asc(jobEvents.at))
					.limit(200),
		deps.db
			.select({ contact_id: appointments.contactId, at: appointments.startsAt })
			.from(appointments)
			.where(
				and(
					inArray(appointments.contactId, contactIds),
					eq(appointments.status, "booked"),
					gte(appointments.startsAt, now),
				),
			)
			.orderBy(asc(appointments.startsAt)),
	]);
	return rows.map(({ job, name, address }) => {
		const from =
			opened.find((e) => e.jobId === job.id && e.state === "accepted") ??
			opened.find((e) => e.jobId === job.id);
		const visit =
			visits.find((v) => v.contact_id === job.contactId)?.at ?? null;
		const phase =
			job.nextPhaseFollowUpAt !== null && job.nextPhaseFollowUpAt >= now
				? job.nextPhaseFollowUpAt
				: null;
		const next =
			visit === null ? phase : phase === null || visit < phase ? visit : phase;
		return {
			id: job.id,
			contact_id: job.contactId,
			contact: name,
			status: job.status,
			service_id: job.serviceId,
			title: from?.title ?? null,
			address,
			next_date: next,
			value:
				from === undefined
					? null
					: { minor: from.totalMinor, currency: from.currency },
			events: events.map((e) => ({ kind: e.kind, at: e.at })),
		};
	});
}

/** Buyer requests still waiting for the owner, by product. */
export async function waitingOffersByProduct(
	deps: ServiceDeps,
	product_ids: readonly string[],
): Promise<Map<string, number>> {
	if (product_ids.length === 0) return new Map();
	const rows = await deps.db
		.select({ product_id: productRequests.productId, n: count() })
		.from(productRequests)
		.where(
			and(
				inArray(productRequests.productId, [...product_ids]),
				eq(productRequests.status, "pending_owner_approval"),
			),
		)
		.groupBy(productRequests.productId);
	return new Map(rows.map((row) => [row.product_id, row.n]));
}

/** A job's estimates, newest first: the version on record now. */
export function estimatesOfJob(deps: ServiceDeps, job_id: string) {
	if (!isUuid(job_id)) return Promise.resolve([]);
	return deps.db
		.select({
			id: estimates.id,
			number: estimates.number,
			total_minor: estimates.totalMinor,
			currency: estimates.currency,
			state: estimates.state,
		})
		.from(estimates)
		.where(eq(estimates.jobId, job_id))
		.orderBy(desc(estimates.number))
		.limit(100);
}

/** Issued invoices not yet paid in full, newest first. */
export const owedInvoices = (deps: ServiceDeps) =>
	listInvoices(deps, inArray(invoices.state, [...OWED]));

export interface CallSummary {
	readonly id: string;
	readonly started_at: Date;
	readonly ended_at: Date | null;
	readonly direction: string;
	readonly from: string | null;
	readonly contact_id: string | null;
	readonly contact: string | null;
	readonly urgent: boolean;
	readonly simulated: boolean;
	readonly end_reason: string | null;
	readonly summary: string | null;
	/** D-188: why code screened it as spam; null when not, and always null on an urgent call. */
	readonly spam_reason: string | null;
}

/** Calls, newest first, a page at a time (`before` an instant). */
export async function callList(
	deps: ServiceDeps,
	options: { limit?: number; before?: Date; contact_id?: string } = {},
): Promise<CallSummary[]> {
	const limit = Math.min(Math.max(1, options.limit ?? 50), 200);
	return deps.db
		.select({
			id: calls.id,
			started_at: calls.startedAt,
			ended_at: calls.endedAt,
			direction: calls.direction,
			from: calls.fromE164,
			contact_id: calls.contactId,
			contact: contacts.fullName,
			urgent: calls.urgent,
			simulated: calls.isSimulated,
			end_reason: calls.endReason,
			summary: calls.summary,
			spam_reason: sql<
				string | null
			>`case when ${calls.urgent} then null else ${calls.spamReason} end`,
		})
		.from(calls)
		.leftJoin(contacts, eq(contacts.id, calls.contactId))
		.where(
			and(
				options.before === undefined
					? undefined
					: lt(calls.startedAt, options.before),
				options.contact_id === undefined
					? undefined
					: eq(calls.contactId, options.contact_id),
			),
		)
		.orderBy(desc(calls.startedAt), desc(calls.id))
		.limit(limit);
}

/** Live contacts, newest first; a search matches name, number or email. */
export async function contactList(
	deps: ServiceDeps,
	query?: string,
): Promise<
	{
		id: string;
		name: string | null;
		phone: string | null;
		email: string | null;
		created_at: Date;
	}[]
> {
	const like =
		query === undefined || query === ""
			? undefined
			: `%${query.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
	return deps.db
		.select({
			id: contacts.id,
			name: contacts.fullName,
			phone: contacts.phoneE164,
			email: contacts.email,
			created_at: contacts.createdAt,
		})
		.from(contacts)
		.where(
			and(
				isNull(contacts.deletedAt),
				like === undefined
					? undefined
					: sql`(${contacts.fullName} ilike ${like} or ${contacts.phoneE164} ilike ${like} or ${contacts.email} ilike ${like})`,
			),
		)
		.orderBy(desc(contacts.createdAt), desc(contacts.id))
		.limit(200);
}
