import { z } from "zod";
import {
	canTransitionJob,
	JOB_STATUSES,
	type JobStatus,
} from "../jobs/machine.js";
import { transitionRequiresOwner } from "../lead/machine.js";
import { leadMachine } from "../lead/machines.js";
import { MAX_AMOUNT_MINOR_UNITS } from "../pricing/money_math.js";
import { LEAD_STATUSES, type LeadStatus } from "../shared/enums.js";
import { err, ok, type Result } from "../shared/result.js";
import {
	LOST_REASONS,
	OWNER_ACTIONS,
	type OwnerAction,
	QUOTE_CHANNELS,
	SWITCHABLE_FUNCTION_KEYS,
} from "./vocabularies.js";

/**
 * The payload of each owner action (owner tool server specification, sections 3 and 4):
 * one strict schema per action, holding ids, enums, dates, booleans and bounded integers
 * only, never names or caller text. Status actions freeze `expected_from` and carry one
 * owner edge only, read from the lead and job machines. What needs the stored records
 * (the status still equal, a `quote_sent` event for lost -> quoted, dates not in the
 * future, ownership of a lead or job site) is the service's check, not this one.
 */

const uuid = z
	.string()
	.regex(
		/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
	);
const calendarDate = z.iso.date();
const oneOf = (values: readonly string[]) =>
	z.string().refine((value) => values.includes(value));
const leadStatus = z.enum(LEAD_STATUSES);

/*
 * The machines are read ONCE, when this module loads, into frozen copies: a later change
 * to the lead or job machine object cannot widen or narrow what a payload may carry.
 */

/** Statuses with an owner edge into `quoted`: what record_quote_sent may start from. */
const QUOTE_FROM: readonly LeadStatus[] = Object.freeze(
	LEAD_STATUSES.filter((status) =>
		transitionRequiresOwner(leadMachine, status, "quoted"),
	),
);

/** Statuses with an owner edge into `completed`. */
const COMPLETE_FROM: readonly JobStatus[] = Object.freeze(
	JOB_STATUSES.filter(
		(status) => canTransitionJob(status, "completed", "owner").ok,
	),
);

/**
 * The (expected_from, to) pairs set_lead_status may carry: an owner-only edge of the
 * lead machine not into `quoted` (that is record_quote_sent), plus the specification's
 * one new owner edge, lost -> quoted.
 */
export const SET_LEAD_STATUS_PAIRS: readonly (readonly [
	LeadStatus,
	LeadStatus,
])[] = Object.freeze(
	LEAD_STATUSES.flatMap((from) =>
		LEAD_STATUSES.filter(
			(to) =>
				(from === "lost" && to === "quoted") ||
				(to !== "quoted" && transitionRequiresOwner(leadMachine, from, to)),
		).map((to) => Object.freeze([from, to] as const)),
	),
);
const SET_LEAD_STATUS_KEYS: ReadonlySet<string> = new Set(
	SET_LEAD_STATUS_PAIRS.map(([from, to]) => `${from}>${to}`),
);

function isLeadStatusEdge(from: LeadStatus, to: LeadStatus): boolean {
	return SET_LEAD_STATUS_KEYS.has(`${from}>${to}`);
}

/** Frozen: no importer can swap a schema for a looser one. */
export const ownerActionPayloadSchemas = Object.freeze({
	record_quote_sent: z
		.strictObject({
			lead_id: uuid,
			expected_from: leadStatus.refine((status) => QUOTE_FROM.includes(status)),
			sent_on: calendarDate,
			channel: oneOf(QUOTE_CHANNELS.values),
			amount_minor: z.int().min(0).max(MAX_AMOUNT_MINOR_UNITS).optional(),
			currency: z
				.string()
				.regex(/^[A-Z]{3}$/)
				.optional(),
		})
		.refine(
			(payload) =>
				(payload.amount_minor === undefined) ===
				(payload.currency === undefined),
			{ message: "an amount needs a currency, and a currency an amount" },
		),
	set_lead_status: z
		.strictObject({
			lead_id: uuid,
			expected_from: leadStatus,
			to: leadStatus,
			lost_reason: oneOf(LOST_REASONS.values).optional(),
		})
		.refine((payload) => isLeadStatusEdge(payload.expected_from, payload.to), {
			message: "not a single owner edge",
		})
		.refine(
			(payload) => payload.lost_reason === undefined || payload.to === "lost",
			{ message: "a lost reason goes only with lost" },
		),
	create_job: z.strictObject({
		contact_id: uuid,
		lead_id: uuid.optional(),
		job_site_id: uuid.optional(),
	}),
	mark_job_complete: z.strictObject({
		job_id: uuid,
		expected_from: z
			.enum(JOB_STATUSES)
			.refine((status) => COMPLETE_FROM.includes(status)),
		completed_on: calendarDate,
	}),
	mark_no_show: z.strictObject({ appointment_id: uuid }),
	acknowledge_emergency: z.strictObject({ task_id: uuid }),
	set_automation_switch: z.strictObject({
		function_key: oneOf(SWITCHABLE_FUNCTION_KEYS),
		on: z.boolean(),
	}),
	request_unmask: z.strictObject({ contact_id: uuid }),
} as const satisfies Record<OwnerAction, z.ZodType>);

export type OwnerActionPayload<A extends OwnerAction> = z.output<
	(typeof ownerActionPayloadSchemas)[A]
>;

export type ParsedOwnerAction = {
	[A in OwnerAction]: { action: A; payload: OwnerActionPayload<A> };
}[OwnerAction];

export interface PayloadError {
	code: "unknown_action" | "invalid_payload";
	message: string;
}

function isOwnerAction(value: unknown): value is OwnerAction {
	return (
		typeof value === "string" &&
		(OWNER_ACTIONS as readonly string[]).includes(value)
	);
}

/** Only a plain object: no inherited fields can stand in for missing ones. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return false;
	}
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

/** Validates an action and its payload; the error never echoes the input. */
export function parseOwnerActionPayload(
	action: unknown,
	payload: unknown,
): Result<ParsedOwnerAction, PayloadError> {
	if (!isOwnerAction(action)) {
		return err({
			code: "unknown_action",
			message: "Not an owner action.",
		});
	}
	const parsed = isPlainObject(payload)
		? ownerActionPayloadSchemas[action].safeParse(payload)
		: undefined;
	if (!parsed?.success) {
		return err({
			code: "invalid_payload",
			message: `The payload does not match the ${action} schema.`,
		});
	}
	return ok({ action, payload: parsed.data } as ParsedOwnerAction);
}
