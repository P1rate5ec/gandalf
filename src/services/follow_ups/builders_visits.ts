import { and, eq, gt, gte, inArray, lte } from "drizzle-orm";
import {
	appointments,
	appointmentTypes,
	calls,
	inboundMessages,
	leads,
} from "../../db/schema.js";
import { wordsForInstant } from "../../domain/automations/run/local_days.js";
import type { RunnableTrigger } from "../../domain/automations/run/runnable.js";
import {
	type AppointmentType,
	SITE_VISIT,
} from "../../domain/automations/run/settings.js";
import {
	OWNER_APPOINTMENT,
	APPOINTMENT_TYPES as SCHEDULED_TYPES,
	type AppointmentType as ScheduledType,
} from "../../domain/scheduling/appointment_types.js";
import type { FollowUpContext } from "./context.js";
import {
	type Builder,
	type Draft,
	derivedId,
	draft,
	firstReason,
	MAX_SOURCES,
	MINUTE_MS,
	recipientsOf,
	staleMs,
} from "./drafts.js";

/* Visits: reminders (2, 13), the no-show rebook (2, 24), and a lead nobody reached (4). */

const TYPE_WORDS: Readonly<Record<AppointmentType, string>> = {
	estimate_visit: "visit",
	pickup: "pickup",
	delivery: "delivery",
	owner_call: "call",
};

const SCHEDULED: Readonly<Record<ScheduledType, AppointmentType>> = {
	estimate_visit: "estimate_visit",
	owner_call: "owner_call",
	pickup_slot: "pickup",
	delivery_slot: "delivery",
};

/**
 * The kind of a visit: what the owner recorded, else what the booking wrote in front of its
 * purpose (booking.ts writes it, from a configured type), else a site visit.
 */
function typeOf(
	ctx: FollowUpContext,
	recorded: string | null,
	purpose: string | null,
): AppointmentType {
	if (recorded !== null) return recorded as AppointmentType;
	const booked = SCHEDULED_TYPES.find(
		(type) =>
			ctx.deps.config.scheduling.types[type] !== undefined &&
			purpose?.startsWith(`${OWNER_APPOINTMENT[type]}: `),
	);
	return booked === undefined ? SITE_VISIT : SCHEDULED[booked];
}

/** The longest offset that can be set is a year (settings.ts). */
const LONGEST_OFFSET_MS = 525_600 * MINUTE_MS;

function reminders(
	trigger: Extract<
		RunnableTrigger,
		"reminder_before_visit" | "reminder_other_appointment_types"
	>,
): Builder {
	const site = trigger === "reminder_before_visit";
	return {
		needs: ["reminder_offsets_minutes"],
		async drafts(ctx, source_id) {
			const { db } = ctx.deps;
			const offsets = ctx.settings.reminder_offsets_minutes ?? {};
			const rows = await db
				.select({ visit: appointments, type: appointmentTypes.type })
				.from(appointments)
				.leftJoin(
					appointmentTypes,
					eq(appointmentTypes.appointmentId, appointments.id),
				)
				.where(
					source_id === undefined
						? and(
								eq(appointments.status, "booked"),
								gt(appointments.startsAt, ctx.now),
								lte(
									appointments.startsAt,
									new Date(ctx.now_ms + LONGEST_OFFSET_MS),
								),
							)
						: eq(appointments.id, source_id),
				)
				.orderBy(appointments.startsAt)
				.limit(MAX_SOURCES);
			const people = await recipientsOf(
				ctx,
				rows.map((row) => row.visit.contactId),
			);
			const ids = rows.map((row) => row.visit.id);
			const moved = new Set(
				ids.length === 0
					? []
					: (
							await db
								.select({ from: appointments.rescheduledFromId })
								.from(appointments)
								.where(inArray(appointments.rescheduledFromId, ids))
						).map((row) => row.from),
			);
			const out: Draft[] = [];
			for (const { visit, type: recorded } of rows) {
				const type = typeOf(ctx, recorded, visit.purpose);
				if ((type === SITE_VISIT) !== site) continue;
				const recipient = people.get(visit.contactId);
				if (recipient === undefined) continue;
				const starts = visit.startsAt.getTime();
				const ascending = [...(offsets[type] ?? [])].sort((a, b) => a - b);
				for (const [i, minutes] of ascending.entries()) {
					const due = starts - minutes * MINUTE_MS;
					/* A later (nearer) offset replaces this one once it is due itself. */
					const nearer = ascending[i - 1];
					const until =
						nearer === undefined ? starts : starts - nearer * MINUTE_MS;
					if (source_id === undefined && due > ctx.now_ms) continue;
					out.push(
						draft({
							trigger,
							source_id: visit.id,
							entity: "appointment",
							subject_id: derivedId("visit", visit.id, String(minutes)),
							occurrence: `offset-${minutes}`,
							recipient,
							started_at: Math.min(visit.createdAt.getTime(), ctx.now_ms),
							/* Booked inside the offset: due from the booking on. */
							due_at: Math.max(due, visit.createdAt.getTime()),
							latest_at: until - 1000,
							facts: {
								visit_time: wordsForInstant(starts, ctx.timezone),
								visit_type: TYPE_WORDS[type],
							},
							excluded: firstReason(
								[visit.status !== "booked", "visit_not_booked"],
								[moved.has(visit.id), "visit_moved"],
								[starts <= ctx.now_ms, "visit_begun"],
							),
						}),
					);
				}
			}
			return out;
		},
	};
}

export const reminderBeforeVisit = reminders("reminder_before_visit");
export const reminderOtherTypes = reminders("reminder_other_appointment_types");

/** 2 and 24: one message per visit the owner marked missed, if they have not booked again. */
export const noShowRebook: Builder = {
	needs: ["no_show_wait_minutes"],
	async drafts(ctx, source_id) {
		const { db } = ctx.deps;
		const wait = (ctx.settings.no_show_wait_minutes ?? 0) * MINUTE_MS;
		const stale = staleMs(ctx);
		const rows = await db
			.select()
			.from(appointments)
			.where(
				source_id === undefined
					? and(
							eq(appointments.status, "no_show"),
							gte(appointments.updatedAt, new Date(ctx.now_ms - wait - stale)),
						)
					: eq(appointments.id, source_id),
			)
			.orderBy(appointments.updatedAt)
			.limit(MAX_SOURCES);
		const people = await recipientsOf(
			ctx,
			rows.map((row) => row.contactId),
		);
		const out: Draft[] = [];
		for (const row of rows) {
			const recipient = people.get(row.contactId);
			if (recipient === undefined) continue;
			/* markNoShow sets updated_at; the status is final, so it is the time of the mark. */
			const marked = row.updatedAt.getTime();
			const again = await db
				.select({ id: appointments.id })
				.from(appointments)
				.where(
					and(
						eq(appointments.contactId, row.contactId),
						eq(appointments.status, "booked"),
						gt(appointments.startsAt, row.startsAt),
					),
				)
				.limit(1);
			out.push(
				draft({
					trigger: "no_show_rebook",
					source_id: row.id,
					entity: "appointment",
					subject_id: row.id,
					occurrence: "no_show",
					recipient,
					/* Anything they said or booked since the missed visit stops it. */
					started_at: row.startsAt.getTime(),
					due_at: marked + wait,
					latest_at: marked + wait + stale,
					facts: {
						visit_time: wordsForInstant(row.startsAt.getTime(), ctx.timezone),
					},
					excluded: firstReason(
						[row.status !== "no_show", "not_a_no_show"],
						[again.length > 0, "booked_again"],
					),
				}),
			);
		}
		return out;
	},
};

/** True when this lead's person called or wrote after it came in, or has a visit. */
export async function leadReached(
	ctx: FollowUpContext,
	lead: {
		id: string;
		contactId: string;
		createdAt: Date;
		callId: string | null;
	},
): Promise<boolean> {
	const { db } = ctx.deps;
	const visit = await db
		.select({ id: appointments.id })
		.from(appointments)
		.where(eq(appointments.leadId, lead.id))
		.limit(1);
	if (visit.length > 0) return true;
	const called = await db
		.select({ id: calls.id })
		.from(calls)
		.where(
			and(
				eq(calls.contactId, lead.contactId),
				eq(calls.direction, "inbound"),
				gt(calls.startedAt, lead.createdAt),
			),
		)
		.limit(1);
	if (called.length > 0) return true;
	const wrote = await db
		.select({ id: inboundMessages.id })
		.from(inboundMessages)
		.where(
			and(
				eq(inboundMessages.contactId, lead.contactId),
				gt(inboundMessages.receivedAt, lead.createdAt),
			),
		)
		.limit(1);
	return wrote.length > 0;
}

/** 4: up to the owner's number of texts to a new lead nobody has reached. */
export const newLeadNotReached: Builder = {
	needs: ["lead_wait_minutes", "lead_second_wait_minutes"],
	async drafts(ctx, source_id) {
		const { settings } = ctx;
		const wait = (settings.lead_wait_minutes ?? 0) * MINUTE_MS;
		const between = (settings.lead_second_wait_minutes ?? 0) * MINUTE_MS;
		const times = settings.lead_follow_up_max_sends ?? 1;
		const stale = staleMs(ctx);
		const rows = await ctx.deps.db
			.select()
			.from(leads)
			.where(
				source_id === undefined
					? and(
							eq(leads.status, "new"),
							gte(
								leads.createdAt,
								new Date(ctx.now_ms - wait - times * between - stale),
							),
						)
					: eq(leads.id, source_id),
			)
			.orderBy(leads.createdAt)
			.limit(MAX_SOURCES);
		const people = await recipientsOf(
			ctx,
			rows.map((row) => row.contactId),
		);
		const out: Draft[] = [];
		for (const row of rows) {
			if (row.contactId === null) continue;
			const recipient = people.get(row.contactId);
			if (recipient === undefined) continue;
			const created = row.createdAt.getTime();
			const reached = await leadReached(ctx, {
				...row,
				contactId: row.contactId,
			});
			for (let n = 1; n <= times; n++) {
				const due = created + wait + (n - 1) * between;
				if (source_id === undefined && due > ctx.now_ms) break;
				out.push(
					draft({
						trigger: "new_lead_not_reached",
						source_id: row.id,
						entity: "lead",
						subject_id: row.id,
						occurrence: `attempt-${n}`,
						recipient,
						started_at: created,
						due_at: due,
						/* An attempt gives way to the next: two are never due at once. */
						latest_at: due + (n < times ? between - 1000 : stale),
						excluded: firstReason(
							[row.status !== "new", "lead_moved_on"],
							[reached, "lead_reached"],
						),
					}),
				);
			}
		}
		return out;
	},
};
