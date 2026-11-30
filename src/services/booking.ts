import { and, desc, eq, gt, lt, ne, sql } from "drizzle-orm";
import type { BusinessConfig } from "../config/business.js";
import { appointments, auditEvents, leads } from "../db/schema.js";
import {
	type AppointmentType,
	type AvailabilityRules,
	type BookableError,
	configuredTypes,
	generateSlots,
	type Interval,
	isBookableSlot,
	OWNER_APPOINTMENT,
	type Slot,
	validateRules,
} from "../domain/scheduling/index.js";
import { err, ok, type Result } from "../domain/shared/result.js";
import { recordAudit } from "./audit.js";
import {
	getReachableContactForCall,
	reachableContactOfCall,
} from "./contacts.js";
import {
	type DbOrTx,
	inTransaction,
	isUuid,
	lockCall,
	type ServiceDeps,
	SQLSTATE_EXCLUSION_VIOLATION,
	sqlState,
} from "./deps.js";
import { advanceLead } from "./lead_status.js";
import { newVisitNumber } from "./visit_number.js";

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;
const DEFAULT_SLOT_LIMIT = 5;
const MAX_SLOT_LIMIT = 20;

export type SchedulingRules = AvailabilityRules & { resource_id: string };

/** Minutes after midnight of a validated HH:MM time. */
const minutesOf = (time: string): number =>
	Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

/**
 * Availability rules from config, or why self-service booking is off (fail closed, R-08). With
 * a `type`, its own length replaces `slot_minutes` and windows too short for it are left out.
 */
export function schedulingRules(
	config: BusinessConfig,
	type?: AppointmentType,
): Result<SchedulingRules, { reason: string }> {
	const scheduling = config.scheduling;
	if (!scheduling.enabled) return err({ reason: "disabled" });
	const timezone = config.locale.timezone;
	if (timezone === undefined) return err({ reason: "no_timezone" });
	const typed = type === undefined ? undefined : scheduling.types[type];
	if (type !== undefined && typed === undefined)
		return err({ reason: "type_not_offered" });
	const slot_minutes = typed?.minutes ?? scheduling.slot_minutes;
	if (slot_minutes === undefined || scheduling.max_days_ahead === undefined) {
		return err({ reason: "incomplete_rules" });
	}
	const weekly = scheduling.weekly.filter(
		(window) =>
			typed === undefined ||
			minutesOf(window.close) - minutesOf(window.open) >= slot_minutes,
	);
	if (weekly.length === 0) return err({ reason: "no_weekly_windows" });
	const rules: AvailabilityRules = {
		timezone,
		weekly: weekly.map((window) => ({
			day: window.day,
			start: window.open,
			end: window.close,
		})),
		slot_minutes,
		buffer_minutes: scheduling.buffer_minutes,
		min_lead_minutes: scheduling.min_lead_minutes,
		max_days_ahead: scheduling.max_days_ahead,
		closed_dates: [
			...scheduling.closed_dates,
			...(config.hours?.closed_dates ?? []),
		],
	};
	const valid = validateRules(rules);
	if (!valid.ok) return err({ reason: valid.error.code });
	return ok({ ...valid.value, resource_id: scheduling.resource_id });
}

/** The PostgreSQL exclusion-constraint violation that guards against double booking. */
export function isSlotTakenError(error: unknown): boolean {
	return sqlState(error) === SQLSTATE_EXCLUSION_VIOLATION;
}

async function bookedIntervals(
	db: DbOrTx,
	rules: SchedulingRules,
	range: Interval,
	excludeId?: string,
): Promise<Interval[]> {
	const pad = rules.buffer_minutes * MS_PER_MINUTE;
	const conditions = [
		eq(appointments.resourceId, rules.resource_id),
		eq(appointments.status, "booked"),
		gt(appointments.endsAt, new Date(range.starts_at.getTime() - pad)),
		lt(appointments.startsAt, new Date(range.ends_at.getTime() + pad)),
	];
	if (excludeId !== undefined) conditions.push(ne(appointments.id, excludeId));
	const rows = await db
		.select({ starts_at: appointments.startsAt, ends_at: appointments.endsAt })
		.from(appointments)
		.where(and(...conditions));
	return rows;
}

export type FindSlotsResult =
	| { status: "disabled"; reason: string }
	| { status: "ok"; slots: Slot[]; timezone: string };

export async function findSlots(
	deps: ServiceDeps,
	options: { from?: Date; to?: Date; limit?: number; type?: AppointmentType },
): Promise<FindSlotsResult> {
	const rules = schedulingRules(deps.config, options.type);
	if (!rules.ok) return { status: "disabled", reason: rules.error.reason };
	const now = deps.clock.now();
	const from = options.from ?? now;
	const to =
		options.to ??
		new Date(now.getTime() + (rules.value.max_days_ahead + 1) * MS_PER_DAY);
	const limit = Math.min(
		Math.max(1, options.limit ?? DEFAULT_SLOT_LIMIT),
		MAX_SLOT_LIMIT,
	);
	const booked = await bookedIntervals(deps.db, rules.value, {
		starts_at: from,
		ends_at: to,
	});
	const slots = generateSlots(rules.value, { from, to }, booked, now, limit);
	return { status: "ok", slots, timezone: rules.value.timezone };
}

export type SlotError =
	| { code: "scheduling_disabled"; reason: string }
	| { code: "not_bookable"; reason: BookableError["code"] }
	| { code: "slot_taken" };

function slotError(error: BookableError): SlotError {
	return error.code === "overlaps"
		? { code: "slot_taken" }
		: { code: "not_bookable", reason: error.code };
}

/** Re-validates a requested start against the rules and current bookings. */
export async function checkSlot(
	deps: ServiceDeps,
	starts_at: Date,
	excludeAppointmentId?: string,
	type?: AppointmentType,
): Promise<Result<Interval, SlotError>> {
	const rules = schedulingRules(deps.config, type);
	if (!rules.ok)
		return err({ code: "scheduling_disabled", reason: rules.error.reason });
	const interval = {
		starts_at,
		ends_at: new Date(
			starts_at.getTime() + rules.value.slot_minutes * MS_PER_MINUTE,
		),
	};
	const booked = await bookedIntervals(
		deps.db,
		rules.value,
		interval,
		excludeAppointmentId,
	);
	const result = isBookableSlot(
		rules.value,
		interval,
		booked,
		deps.clock.now(),
	);
	return result.ok ? ok(result.value) : err(slotError(result.error));
}

export type BookError =
	| SlotError
	| { code: "contact_not_confirmed" }
	| { code: "lead_not_in_call" };

export interface BookInput {
	call_id: string;
	contact_id: string;
	starts_at: Date;
	purpose: string;
	lead_id?: string;
	/** Required, and an `act` type, when appointment types are configured. */
	type?: AppointmentType;
	/**
	 * A web form: the visitor typed the details and agreed to them on the read-back page. Nothing
	 * shows that the phone or mailbox is theirs, so the contact stays unverified; it must still be
	 * this submission's own and be reachable.
	 */
	agreed_in_writing?: true;
}

/** Why the configured types do not let this booking be made, whatever a tool decided. */
function typeProblem(
	config: BusinessConfig,
	type: AppointmentType | undefined,
): string | undefined {
	const { types } = config.scheduling;
	if (configuredTypes(types).length === 0) return undefined;
	if (type === undefined) return "type_required";
	return types[type]?.mode === "draft" ? "type_is_draft" : undefined;
}

export interface Booked {
	appointment_id: string;
	starts_at: Date;
	ends_at: Date;
	/** Absent when the owner handles every change (self_service_changes: owner_task_only). */
	visit_number?: string;
	lead_transition?: { ok: true } | { ok: false; code: string };
	/** P6b-1: this call had already booked this caller, slot and type; nothing new was written. */
	already_booked?: true;
}

/**
 * P6b-1: the live booking this call already made for this contact at this start and of this type
 * (the type is read from the call's own `appointment_booked` audit row), or undefined. A model
 * that repeats a booking under a new tool_call_id gets this one back instead of a second row or a
 * false slot_taken. A visit moved here by a reschedule is not a booking and does not match.
 */
export async function bookedOnCall(
	deps: ServiceDeps,
	input: {
		call_id: string;
		contact_id: string;
		starts_at: Date;
		type?: AppointmentType;
	},
): Promise<Booked | undefined> {
	if (!isUuid(input.call_id) || !isUuid(input.contact_id)) return undefined;
	const typeOf = sql`${auditEvents.data}->>'type'`;
	const [row] = await deps.db
		.select({
			id: appointments.id,
			starts_at: appointments.startsAt,
			ends_at: appointments.endsAt,
			visit_number: appointments.visitNumber,
		})
		.from(appointments)
		.innerJoin(
			auditEvents,
			and(
				eq(auditEvents.entityId, sql`${appointments.id}::text`),
				eq(auditEvents.action, "appointment_booked"),
				eq(auditEvents.callId, input.call_id),
			),
		)
		.where(
			and(
				eq(appointments.createdByCallId, input.call_id),
				eq(appointments.contactId, input.contact_id),
				eq(appointments.status, "booked"),
				eq(appointments.startsAt, input.starts_at),
				input.type === undefined
					? sql`${typeOf} is null`
					: sql`${typeOf} = ${input.type}`,
			),
		)
		.orderBy(desc(appointments.createdAt))
		.limit(1);
	if (row === undefined) return undefined;
	return {
		appointment_id: row.id,
		starts_at: row.starts_at,
		ends_at: row.ends_at,
		...(row.visit_number === null ? {} : { visit_number: row.visit_number }),
		already_booked: true,
	};
}

export async function bookAppointment(
	deps: ServiceDeps,
	input: BookInput,
): Promise<Result<Booked, BookError>> {
	const { type } = input;
	const refused = typeProblem(deps.config, type);
	if (refused !== undefined)
		return err({ code: "scheduling_disabled", reason: refused });
	const rules = schedulingRules(deps.config, type);
	if (!rules.ok)
		return err({ code: "scheduling_disabled", reason: rules.error.reason });
	const purpose =
		type === undefined
			? input.purpose
			: `${OWNER_APPOINTMENT[type]}: ${input.purpose}`;
	const own =
		input.agreed_in_writing === true
			? await reachableContactOfCall(deps, input.call_id)
			: (await getReachableContactForCall(deps, input.call_id))?.contact_id;
	if (own === undefined || own !== input.contact_id) {
		return err({ code: "contact_not_confirmed" });
	}
	const now = deps.clock.now();
	try {
		return await inTransaction(deps, async (tx, txDeps) => {
			// Serialized per call, so two repeats of one booking cannot both pass the check below.
			await lockCall(tx, input.call_id);
			const existing = await bookedOnCall(txDeps, {
				call_id: input.call_id,
				contact_id: input.contact_id,
				starts_at: input.starts_at,
				...(type === undefined ? {} : { type }),
			});
			if (existing !== undefined) return ok(existing);
			const slot = await checkSlot(txDeps, input.starts_at, undefined, type);
			if (!slot.ok) return slot;
			if (input.lead_id !== undefined) {
				const leadOk = await leadBelongsToCall(
					txDeps,
					input.lead_id,
					input.call_id,
				);
				if (!leadOk) return err({ code: "lead_not_in_call" as const });
			}
			const appointment_id = txDeps.ids.uuid();
			const visit_number = await newVisitNumber(txDeps);
			await tx.insert(appointments).values({
				id: appointment_id,
				contactId: input.contact_id,
				leadId: input.lead_id ?? null,
				resourceId: rules.value.resource_id,
				startsAt: slot.value.starts_at,
				endsAt: slot.value.ends_at,
				status: "booked",
				purpose: purpose.slice(0, 300),
				visitNumber: visit_number ?? null,
				createdByCallId: input.call_id,
				createdAt: now,
				updatedAt: now,
			});
			const booked: Booked = {
				appointment_id,
				starts_at: slot.value.starts_at,
				ends_at: slot.value.ends_at,
				...(visit_number === undefined ? {} : { visit_number }),
			};
			if (input.lead_id !== undefined) {
				const moved = await advanceLead(
					txDeps,
					input.lead_id,
					"estimate_scheduled",
					"receptionist",
				);
				booked.lead_transition = moved.ok
					? { ok: true }
					: { ok: false, code: moved.error.code };
			}
			await recordAudit(tx, {
				actor_type: "receptionist",
				action: "appointment_booked",
				entity_type: "appointment",
				entity_id: appointment_id,
				call_id: input.call_id,
				data: {
					resource_id: rules.value.resource_id,
					lead_linked: input.lead_id !== undefined,
					...(type === undefined ? {} : { type }),
				},
				at: now,
			});
			return ok(booked);
		});
	} catch (error) {
		if (!isSlotTakenError(error)) throw error;
		await recordAudit(deps.db, {
			actor_type: "receptionist",
			action: "booking_slot_taken",
			call_id: input.call_id,
			data: { detected_by: "exclusion_constraint" },
			at: now,
		});
		return err({ code: "slot_taken" });
	}
}

async function leadBelongsToCall(
	deps: ServiceDeps,
	lead_id: string,
	call_id: string,
): Promise<boolean> {
	if (!isUuid(lead_id)) return false;
	const [row] = await deps.db
		.select({ id: leads.id })
		.from(leads)
		.where(and(eq(leads.id, lead_id), eq(leads.callId, call_id)));
	return row !== undefined;
}
