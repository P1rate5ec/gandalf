import {
	and,
	asc,
	count,
	desc,
	eq,
	gte,
	inArray,
	lt,
	or,
	sql,
} from "drizzle-orm";
import {
	appointments,
	calls,
	callTurns,
	contacts,
	jobSites,
	leads,
	negotiationEvents,
	outboundMessages,
	pendingActions,
	productRequests,
	products,
	tasks,
	toolInvocations,
} from "../db/schema.js";
import { type LeadSource, shownLeadSource } from "../domain/lead/source.js";
import { err, ok, type Result } from "../domain/shared/result.js";
import { type CallDetail, getCallDetail } from "./calls.js";
import { isUuid, type ServiceDeps } from "./deps.js";
import type { DeletionCounts } from "./retention.js";
import { previewConnectionErase } from "./retention_connections.js";
import { notOfSpamCall } from "./spam_screen.js";

/*
 * Read-only queries for the inspection UI (R-20). Nothing here writes; every
 * list is bounded. Rows are returned as stored (UTC instants, minor units).
 */

const LIST_LIMIT = 200;
const RECENT_LIMIT = 10;

export interface CallListRow {
	id: string;
	started_at: Date;
	from_e164: string | null;
	end_reason: string | null;
	urgent: boolean;
	is_simulated: boolean;
	is_seeded: boolean;
	turn_count: number;
}

const callListColumns = {
	id: calls.id,
	started_at: calls.startedAt,
	from_e164: calls.fromE164,
	end_reason: calls.endReason,
	urgent: calls.urgent,
	is_simulated: calls.isSimulated,
	is_seeded: calls.isSeeded,
	turn_count: sql<number>`(select count(*)::int from call_turns ct where ct.call_id = calls.id)`,
};

export interface CallPage {
	rows: CallListRow[];
	/** Pass as `before` to fetch the next (older) page; null on the last page. */
	next_before: Date | null;
}

export async function listCallRows(
	deps: ServiceDeps,
	options: { limit: number; before?: Date },
): Promise<CallPage> {
	const limit = Math.min(Math.max(1, Math.floor(options.limit)), LIST_LIMIT);
	const rows = await deps.db
		.select(callListColumns)
		.from(calls)
		.where(
			options.before === undefined
				? undefined
				: lt(calls.startedAt, options.before),
		)
		.orderBy(desc(calls.startedAt), desc(calls.id))
		.limit(limit + 1);
	const page = rows.slice(0, limit);
	const last = page[page.length - 1];
	return {
		rows: page,
		next_before: rows.length > limit && last ? last.started_at : null,
	};
}

export interface HeatCell {
	day: number;
	hour: number;
	count: number;
}

export interface Overview {
	open_tasks_by_kind: { kind: string; count: number }[];
	urgent_calls: CallListRow[];
	recent_calls: CallListRow[];
	lead_count: number;
	booked_appointments: number;
	/** Call starts in the last 7 days, UTC weekday (0 Sunday) and hour. */
	heatmap: HeatCell[];
}

export async function getOverview(deps: ServiceDeps): Promise<Overview> {
	const since = new Date(deps.clock.now().getTime() - 7 * 24 * 60 * 60 * 1000);
	const [byKind, urgent, recent, leadCount, bookedCount, stamps] =
		await Promise.all([
			deps.db
				.select({ kind: tasks.kind, count: sql<number>`count(*)::int` })
				.from(tasks)
				.where(sql`${tasks.status} in ('open', 'in_progress')`)
				.groupBy(tasks.kind)
				.orderBy(asc(tasks.kind)),
			deps.db
				.select(callListColumns)
				.from(calls)
				.where(eq(calls.urgent, true))
				.orderBy(desc(calls.startedAt))
				.limit(RECENT_LIMIT),
			deps.db
				.select(callListColumns)
				.from(calls)
				.orderBy(desc(calls.startedAt), desc(calls.id))
				.limit(RECENT_LIMIT),
			deps.db.select({ n: count() }).from(leads),
			deps.db
				.select({ n: count() })
				.from(appointments)
				.where(eq(appointments.status, "booked")),
			deps.db
				.select({ at: calls.startedAt })
				.from(calls)
				.where(gte(calls.startedAt, since))
				.limit(2000),
		]);
	const heat = new Map<string, number>();
	for (const row of stamps) {
		const day = row.at.getUTCDay();
		const hour = row.at.getUTCHours();
		const key = `${day}:${hour}`;
		heat.set(key, (heat.get(key) ?? 0) + 1);
	}
	return {
		open_tasks_by_kind: byKind,
		urgent_calls: urgent,
		recent_calls: recent,
		lead_count: leadCount[0]?.n ?? 0,
		booked_appointments: bookedCount[0]?.n ?? 0,
		heatmap: [...heat.entries()].map(([key, n]) => {
			const [day, hour] = key.split(":");
			return { day: Number(day), hour: Number(hour), count: n };
		}),
	};
}

export interface CallView extends CallDetail {
	contact_name: string | null;
}

export async function getCallView(
	deps: ServiceDeps,
	call_id: string,
): Promise<Result<CallView, { code: "not_found" }>> {
	const detail = await getCallDetail(deps, call_id);
	if (!detail.ok) return err(detail.error);
	let contact_name: string | null = null;
	const contactId = detail.value.call.contactId;
	if (contactId !== null) {
		const [row] = await deps.db
			.select({ name: contacts.fullName })
			.from(contacts)
			.where(eq(contacts.id, contactId));
		contact_name = row?.name ?? null;
	}
	return ok({ ...detail.value, contact_name });
}

export interface LeadRow {
	id: string;
	created_at: Date;
	kind: string;
	status: string;
	job_type: string | null;
	location_text: string | null;
	timing_text: string | null;
	budget_text: string | null;
	details: string | null;
	is_verified: boolean;
	is_seeded: boolean;
	contact_id: string | null;
	contact_name: string | null;
	call_id: string | null;
	/** Where it came from (D-187): the stored source, or the phone for an older lead with a call. */
	source: LeadSource | null;
}

/** The leads of calls screened as spam are left out (D-188); the calls themselves stay listed. */
export async function listLeadRows(deps: ServiceDeps): Promise<LeadRow[]> {
	const rows = await deps.db
		.select({
			id: leads.id,
			created_at: leads.createdAt,
			kind: leads.kind,
			status: leads.status,
			job_type: leads.jobType,
			location_text: leads.locationText,
			timing_text: leads.timingText,
			budget_text: leads.budgetText,
			details: leads.details,
			is_verified: leads.isVerified,
			is_seeded: leads.isSeeded,
			contact_id: leads.contactId,
			contact_name: contacts.fullName,
			call_id: leads.callId,
			source: leads.source,
		})
		.from(leads)
		.leftJoin(contacts, eq(contacts.id, leads.contactId))
		.where(notOfSpamCall(leads.callId))
		.orderBy(desc(leads.createdAt), desc(leads.id))
		.limit(LIST_LIMIT);
	return rows.map((row) => ({ ...row, source: shownLeadSource(row) }));
}

export interface AppointmentRow {
	id: string;
	starts_at: Date;
	ends_at: Date;
	status: string;
	purpose: string | null;
	resource_id: string;
	is_seeded: boolean;
	contact_name: string | null;
}

/** Upcoming (from now, soonest first), then past (most recent first). */
export async function listAppointmentRows(
	deps: ServiceDeps,
): Promise<AppointmentRow[]> {
	const now = deps.clock.now();
	const columns = {
		id: appointments.id,
		starts_at: appointments.startsAt,
		ends_at: appointments.endsAt,
		status: appointments.status,
		purpose: appointments.purpose,
		resource_id: appointments.resourceId,
		is_seeded: appointments.isSeeded,
		contact_name: contacts.fullName,
	};
	const [upcoming, past] = await Promise.all([
		deps.db
			.select(columns)
			.from(appointments)
			.innerJoin(contacts, eq(contacts.id, appointments.contactId))
			.where(gte(appointments.startsAt, now))
			.orderBy(asc(appointments.startsAt))
			.limit(LIST_LIMIT),
		deps.db
			.select(columns)
			.from(appointments)
			.innerJoin(contacts, eq(contacts.id, appointments.contactId))
			.where(lt(appointments.startsAt, now))
			.orderBy(desc(appointments.startsAt))
			.limit(LIST_LIMIT),
	]);
	return [...upcoming, ...past];
}

export interface TaskRow {
	id: string;
	kind: string;
	status: string;
	priority: number;
	title: string;
	body: string | null;
	created_at: Date;
	/** The task's version, as a stale check compares it. */
	updated_at: Date;
	is_seeded: boolean;
	call_id: string | null;
}

/** Open work first, urgent kind on top, then priority, then newest. */
export async function listTaskRows(deps: ServiceDeps): Promise<TaskRow[]> {
	return (
		deps.db
			.select({
				id: tasks.id,
				kind: tasks.kind,
				status: tasks.status,
				priority: tasks.priority,
				title: tasks.title,
				body: tasks.body,
				created_at: tasks.createdAt,
				updated_at: tasks.updatedAt,
				is_seeded: tasks.isSeeded,
				call_id: tasks.callId,
			})
			.from(tasks)
			// D-188: a spam call's tasks ask nothing of the owner.
			.where(notOfSpamCall(tasks.callId))
			.orderBy(
				sql`case when ${tasks.status} in ('open', 'in_progress') then 0 else 1 end`,
				sql`case when ${tasks.kind} = 'urgent' then 0 else 1 end`,
				desc(tasks.priority),
				desc(tasks.createdAt),
				desc(tasks.id),
			)
			.limit(LIST_LIMIT)
	);
}

export interface ProductListRow {
	sku: string;
	name: string;
	list_price_cents: number | null;
	currency: string | null;
	quantity_on_hand: number | null;
	is_active: boolean;
	is_seeded: boolean;
}

export async function listProductRows(
	deps: ServiceDeps,
): Promise<ProductListRow[]> {
	return deps.db
		.select({
			sku: products.sku,
			name: products.name,
			list_price_cents: products.listPriceCents,
			currency: products.currency,
			quantity_on_hand: products.quantityOnHand,
			is_active: products.isActive,
			is_seeded: products.isSeeded,
		})
		.from(products)
		.orderBy(asc(products.sku))
		.limit(LIST_LIMIT);
}

export interface ProductRequestRow {
	id: string;
	created_at: Date;
	kind: string;
	status: string;
	quantity: number;
	unit_price_cents: number | null;
	currency: string | null;
	policy_version: number | null;
	product_name: string;
	sku: string;
	is_seeded: boolean;
	call_id: string | null;
}

export interface NegotiationEventRow {
	id: number;
	created_at: Date;
	decision: string;
	policy_version: number | null;
	quantity: number;
	offered_unit_price_cents: number;
	currency: string | null;
	product_name: string;
	sku: string;
	call_id: string | null;
}

export async function listOffers(deps: ServiceDeps): Promise<{
	requests: ProductRequestRow[];
	events: NegotiationEventRow[];
}> {
	const [requests, events] = await Promise.all([
		deps.db
			.select({
				id: productRequests.id,
				created_at: productRequests.createdAt,
				kind: productRequests.kind,
				status: productRequests.status,
				quantity: productRequests.quantity,
				unit_price_cents: productRequests.unitPriceCents,
				currency: productRequests.currency,
				policy_version: productRequests.policyVersion,
				product_name: products.name,
				sku: products.sku,
				is_seeded: productRequests.isSeeded,
				call_id: productRequests.callId,
			})
			.from(productRequests)
			.innerJoin(products, eq(products.id, productRequests.productId))
			.orderBy(desc(productRequests.createdAt), desc(productRequests.id))
			.limit(LIST_LIMIT),
		deps.db
			.select({
				id: negotiationEvents.id,
				created_at: negotiationEvents.createdAt,
				decision: negotiationEvents.decision,
				policy_version: negotiationEvents.policyVersion,
				quantity: negotiationEvents.quantity,
				offered_unit_price_cents: negotiationEvents.offeredUnitPriceCents,
				currency: products.currency,
				product_name: products.name,
				sku: products.sku,
				call_id: negotiationEvents.callId,
			})
			.from(negotiationEvents)
			.innerJoin(products, eq(products.id, negotiationEvents.productId))
			.orderBy(desc(negotiationEvents.id))
			.limit(LIST_LIMIT),
	]);
	return { requests, events };
}

/**
 * Dry run of `deleteContactData` (R-21): the same selection, counts only, no writes.
 * Keep the conditions in step with retention.ts.
 */
export async function previewContactDeletion(
	deps: ServiceDeps,
	contact_id: string,
): Promise<Result<DeletionCounts, { code: "not_found" | "already_deleted" }>> {
	if (!isUuid(contact_id)) return err({ code: "not_found" });
	const [contact] = await deps.db
		.select()
		.from(contacts)
		.where(eq(contacts.id, contact_id));
	if (contact === undefined) return err({ code: "not_found" });
	if (contact.deletedAt !== null) return err({ code: "already_deleted" });
	const callIds = (
		await deps.db
			.select({ id: calls.id })
			.from(calls)
			.where(
				contact.phoneE164 === null || contact.phoneOwnership !== "caller_id"
					? eq(calls.contactId, contact_id)
					: or(
							eq(calls.contactId, contact_id),
							eq(calls.fromE164, contact.phoneE164),
						),
			)
	).map((row) => row.id);
	const inCalls = callIds.length > 0;
	const total = async (query: Promise<{ n: number }[]>): Promise<number> =>
		(await query)[0]?.n ?? 0;
	const messageScope = inCalls
		? or(
				eq(outboundMessages.contactId, contact_id),
				inArray(outboundMessages.callId, callIds),
			)
		: eq(outboundMessages.contactId, contact_id);
	const [
		job_sites,
		turns,
		leadCount,
		taskCount,
		appointmentCount,
		cancelled,
		actions,
		invocations,
		requests,
	] = await Promise.all([
		total(
			deps.db
				.select({ n: count() })
				.from(jobSites)
				.where(eq(jobSites.contactId, contact_id)),
		),
		inCalls
			? total(
					deps.db
						.select({ n: count() })
						.from(callTurns)
						.where(inArray(callTurns.callId, callIds)),
				)
			: 0,
		total(
			deps.db
				.select({ n: count() })
				.from(leads)
				.where(
					inCalls
						? or(
								eq(leads.contactId, contact_id),
								inArray(leads.callId, callIds),
							)
						: eq(leads.contactId, contact_id),
				),
		),
		total(
			deps.db
				.select({ n: count() })
				.from(tasks)
				.where(
					inCalls
						? or(
								eq(tasks.contactId, contact_id),
								inArray(tasks.callId, callIds),
							)
						: eq(tasks.contactId, contact_id),
				),
		),
		total(
			deps.db
				.select({ n: count() })
				.from(appointments)
				.where(eq(appointments.contactId, contact_id)),
		),
		total(
			deps.db
				.select({ n: count() })
				.from(outboundMessages)
				.where(
					and(messageScope, eq(outboundMessages.status, "pending_approval")),
				),
		),
		inCalls
			? total(
					deps.db
						.select({ n: count() })
						.from(pendingActions)
						.where(inArray(pendingActions.callId, callIds)),
				)
			: 0,
		inCalls
			? total(
					deps.db
						.select({ n: count() })
						.from(toolInvocations)
						.where(inArray(toolInvocations.callId, callIds)),
				)
			: 0,
		total(
			deps.db
				.select({ n: count() })
				.from(productRequests)
				.where(
					inCalls
						? or(
								eq(productRequests.contactId, contact_id),
								inArray(productRequests.callId, callIds),
							)
						: eq(productRequests.contactId, contact_id),
				),
		),
	]);
	// Re-review N-3 (D-163): the same selection as the erase, counted.
	const connected = await previewConnectionErase(deps.db, contact);
	return ok({
		calls: callIds.length,
		turns,
		job_sites,
		leads: leadCount,
		tasks: taskCount,
		appointments: appointmentCount,
		messages_cancelled: cancelled,
		pending_actions: actions,
		product_requests: requests,
		tool_invocations: invocations,
		connection_drafts: connected.drafts,
		connection_invoices: connected.invoices,
		connection_drafts_kept: connected.drafts_kept,
		connection_invoices_kept: connected.invoices_kept,
	});
}

export interface ContactListRow {
	id: string;
	full_name: string | null;
	phone_e164: string | null;
	email: string | null;
	name_verified: boolean;
	phone_verified: boolean;
	email_verified: boolean;
	is_seeded: boolean;
	is_deleted: boolean;
	created_at: Date;
}

const contactListColumns = {
	id: contacts.id,
	full_name: contacts.fullName,
	phone_e164: contacts.phoneE164,
	email: contacts.email,
	name_verified: sql<boolean>`${contacts.nameVerifiedAt} is not null`,
	phone_verified: sql<boolean>`${contacts.phoneVerifiedAt} is not null`,
	email_verified: sql<boolean>`${contacts.emailVerifiedAt} is not null`,
	is_seeded: contacts.isSeeded,
	is_deleted: sql<boolean>`${contacts.deletedAt} is not null`,
	created_at: contacts.createdAt,
};

/** Newest first, bounded. Includes tombstoned (deleted) contacts so their ids stay findable. */
export async function listContactRows(
	deps: ServiceDeps,
): Promise<ContactListRow[]> {
	return deps.db
		.select(contactListColumns)
		.from(contacts)
		.orderBy(desc(contacts.createdAt), desc(contacts.id))
		.limit(LIST_LIMIT);
}

export interface ContactView {
	contact: typeof contacts.$inferSelect;
	job_sites: (typeof jobSites.$inferSelect)[];
	calls: CallListRow[];
	leads: LeadRow[];
	appointments: AppointmentRow[];
	tasks: TaskRow[];
}

/** One contact with the records that reference it by contact id. Read-only. */
export async function getContactView(
	deps: ServiceDeps,
	contact_id: string,
): Promise<Result<ContactView, { code: "not_found" }>> {
	if (!isUuid(contact_id)) return err({ code: "not_found" });
	const [contact] = await deps.db
		.select()
		.from(contacts)
		.where(eq(contacts.id, contact_id));
	if (contact === undefined) return err({ code: "not_found" });
	const [sites, callRows, leadRows, appointmentRows, taskRows] =
		await Promise.all([
			deps.db
				.select()
				.from(jobSites)
				.where(eq(jobSites.contactId, contact_id))
				.orderBy(desc(jobSites.createdAt))
				.limit(LIST_LIMIT),
			deps.db
				.select(callListColumns)
				.from(calls)
				.where(eq(calls.contactId, contact_id))
				.orderBy(desc(calls.startedAt), desc(calls.id))
				.limit(LIST_LIMIT),
			deps.db
				.select({
					id: leads.id,
					created_at: leads.createdAt,
					kind: leads.kind,
					status: leads.status,
					job_type: leads.jobType,
					location_text: leads.locationText,
					timing_text: leads.timingText,
					budget_text: leads.budgetText,
					details: leads.details,
					is_verified: leads.isVerified,
					is_seeded: leads.isSeeded,
					contact_id: leads.contactId,
					contact_name: contacts.fullName,
					call_id: leads.callId,
					source: leads.source,
				})
				.from(leads)
				.leftJoin(contacts, eq(contacts.id, leads.contactId))
				.where(eq(leads.contactId, contact_id))
				.orderBy(desc(leads.createdAt), desc(leads.id))
				.limit(LIST_LIMIT),
			deps.db
				.select({
					id: appointments.id,
					starts_at: appointments.startsAt,
					ends_at: appointments.endsAt,
					status: appointments.status,
					purpose: appointments.purpose,
					resource_id: appointments.resourceId,
					is_seeded: appointments.isSeeded,
					contact_name: contacts.fullName,
				})
				.from(appointments)
				.innerJoin(contacts, eq(contacts.id, appointments.contactId))
				.where(eq(appointments.contactId, contact_id))
				.orderBy(desc(appointments.startsAt))
				.limit(LIST_LIMIT),
			deps.db
				.select({
					id: tasks.id,
					kind: tasks.kind,
					status: tasks.status,
					priority: tasks.priority,
					title: tasks.title,
					body: tasks.body,
					created_at: tasks.createdAt,
					updated_at: tasks.updatedAt,
					is_seeded: tasks.isSeeded,
					call_id: tasks.callId,
				})
				.from(tasks)
				.where(eq(tasks.contactId, contact_id))
				.orderBy(desc(tasks.createdAt), desc(tasks.id))
				.limit(LIST_LIMIT),
		]);
	return ok({
		contact,
		job_sites: sites,
		calls: callRows,
		leads: leadRows.map((row) => ({ ...row, source: shownLeadSource(row) })),
		appointments: appointmentRows,
		tasks: taskRows,
	});
}
