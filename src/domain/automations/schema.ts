import { z } from "zod";

/*
 * The shape of one automation function in the registry (council 2026-11-15, D-050, step 3).
 * Data only: nothing here decides, schedules or sends. The spec that the engine is built
 * from is docs/superpowers/specs/2026-11-15-follow-up-engine-and-job-record.md.
 */

/** Phases as docs/superpowers/plans/2026-11-14-automation-functions-plan.md uses them. */
export const PHASES = [
	"K1",
	"K2",
	"3",
	"4-engine",
	"4a",
	"4b",
	"4c",
	"5",
	"6",
] as const;
export type Phase = (typeof PHASES)[number];

/** "built": the function's logic exists in code and a simulation proves it. */
export const BUILD_STATUSES = ["built", "partly_built", "not_built"] as const;

/** Where the function acts. "screen": a check run by code on the caller's words. */
export const CHANNELS = [
	"voice",
	"text",
	"email",
	"owner_task",
	"screen",
] as const;

/** The channel an inquiry arrives on; used by proofs of 16 (one per channel). */
export const INBOUND_CHANNELS = [
	"call",
	"text",
	"email",
	"web_form",
	"chat",
] as const;

/**
 * Harm tiers of the kernel design (section 5.2). The design classes tools; a function's
 * tier is the highest tier of what the function itself does. A message from an approved
 * template about the recipient's own record is classed 1 here; a reply asking to cancel
 * or move is 3 (owner task only); anything that offers money, a reward or a discount is 4.
 */
export const TIERS = [0, 1, 2, 3, 4] as const;

/**
 * Which kind of consent a send relies on.
 * inbound_call: no outbound send; the AI disclosure on the call (consent_records kind ai_disclosure).
 * transactional_reply: a reply to the person's own contact just now (a call or an inquiry).
 * service_message: about the person's own appointment, quote, hold, job or invoice.
 * marketing: anything sent to many, or not about something they asked for.
 * owner_internal: sent only to the owner's own configured number; no customer is reached.
 */
export const CONSENT_BASES = [
	"owner_internal",
	"inbound_call",
	"transactional_reply",
	"service_message",
	"marketing",
] as const;

/** What the owner must approve before anything is sent (engine rule 5). */
export const OWNER_APPROVALS = [
	"inbound_tool_tiers_apply",
	"approved_template_and_cadence",
	"each_run",
	"each_send",
] as const;

/** Whether the function can carry an offer (money, reward, discount). Any offer is tier 4. */
export const OFFERS = ["none", "only_from_owner_policy"] as const;

export const STOP_CONDITIONS = [
	"reply",
	"stop_keyword",
	"opt_out",
	"invalid_number_or_bounce",
	"booked",
	"declined",
	"owner_marked_lost",
	"lead_won",
	"complaint_open",
	"inbound_contact",
	"appointment_cancelled",
	"appointment_moved",
	"appointment_completed",
	"job_cancelled",
	"hold_released_or_fulfilled",
	"owner_acknowledged",
	"sequence_finished",
	"call_ended",
	"call_limit_reached",
	"contact_deleted",
	"invoice_paid_or_disputed",
] as const;

const text = z.string().trim().min(1);
const questionRef = z.string().regex(/^Q-\d{2}$/);

/** A field the function reads: present in the schema or configuration, or missing. */
export const needSchema = z.discriminatedUnion("state", [
	z.strictObject({
		entity: text,
		field: text,
		state: z.literal("exists"),
		source: z.enum(["db", "config"]),
		/** db: `table.column` (SQL names in src/db/schema.ts); config: a key path of config/business. */
		at: text,
		/** An enum label or value the function relies on. */
		value: text.optional(),
	}),
	z.strictObject({
		entity: text,
		field: text,
		state: z.literal("missing"),
		source: z.enum(["db", "config", "event"]),
		/** Where it would live once built: a new `table.column`, an enum to extend, a config key or an event. */
		would_live_in: text,
		/** An enum label the column lacks today. */
		value: text.optional(),
		note: text.optional(),
	}),
]);
export type Need = z.infer<typeof needSchema>;

const proofSchema = z.strictObject({
	/** Simulation scenario id; when `exists`, tests/e2e/fixtures/<scenario>.yaml is on disk. */
	scenario: z.string().regex(/^[a-z0-9_]+$/),
	exists: z.boolean(),
	proves: text,
	phase: z.enum(PHASES).optional(),
	channel: z.enum(INBOUND_CHANNELS).optional(),
});

const openForOwnerSchema = z
	.strictObject({
		question: text,
		default_meanwhile: text,
		/** An id in docs/decisions/open_questions.md. */
		ref: questionRef.optional(),
		/** Not yet in the register: proposed to the coordinating session. */
		proposed_new: z.literal(true).optional(),
	})
	.refine((q) => (q.ref === undefined) !== (q.proposed_new === undefined), {
		message: "an open question has either a register id or is proposed_new",
	});

/** What a message states about money (spec, "Ruling for Bobby to check: tiers of outbound messages"). */
export const MONEY_STATEMENTS = [
	"none",
	"own_appointment_or_approved_quote",
	"beyond_approved_quote",
] as const;

/**
 * Caps of one trigger. null means "not set": an outbound trigger with a cap not set sends
 * nothing (fail closed); a trigger inside an inbound call sends nothing and has none.
 */
const capsSchema = z.strictObject({
	/** Messages from this trigger to one contact in 24 hours. */
	per_contact_per_day: z.int().positive().nullable(),
	/** Most messages one trigger instance can ever produce. */
	max_sends_per_trigger: z.int().positive().nullable(),
	/** Messages from this trigger in 24 hours, all contacts; set with the owner. */
	per_trigger_per_day: z.int().positive().nullable(),
	/**
	 * recipient_local_except_direct_reply: spec E-19's one exception, a direct first reply
	 * to a message the contact has just sent, within the configured minutes of it.
	 */
	quiet_hours: z.enum([
		"recipient_local",
		"recipient_local_except_direct_reply",
		"not_applicable",
	]),
	note: text.optional(),
});

const triggerSchema = z.strictObject({
	id: z.string().regex(/^[a-z0-9_]+$/),
	entity: text,
	/** Other records the same trigger may be about. */
	also_entities: z.array(text).optional(),
	/** A condition on data and time, written against table.column names. */
	condition: text,
	exclusions: z.array(text),
	/**
	 * The tier of what this trigger does. Outbound: 1 for an approved template to the contact
	 * on record; 4 when it offers money or states money beyond an approved quote. Inbound:
	 * the tier of the tool the call uses.
	 */
	tier: z.literal(TIERS),
	offer: z.enum(OFFERS),
	states_money: z.enum(MONEY_STATEMENTS),
	owner_approval: z.enum(OWNER_APPROVALS),
	/** Stops and caps belong to the trigger: a shared trigger has one set (ruling 2026-11-16). */
	stop_conditions: z.array(z.enum(STOP_CONDITIONS)).min(1),
	caps: capsSchema,
	/** Only a safety path may run with no switch (invariant 7). */
	runs_without_switch: z.strictObject({ reason: text }).optional(),
});
export type Trigger = z.infer<typeof triggerSchema>;

const refinementSchema = z.strictObject({
	/** What changes in the owner's function, in plain words. */
	change: text,
	source: text,
	for_bobby_to_check: z.literal(true),
});

const baseShape = {
	description: text,
	build: text,
	/** The plan's placement. */
	phase: z.enum(PHASES),
	/** Exactly one phase owns "done". */
	owner_of_done: z.enum(PHASES),
	also_touches: z.array(z.enum(PHASES)),
	status: z.enum(BUILD_STATUSES),
	status_note: text,
	/** Repository paths of what is built; required unless not_built. */
	code: z.array(text),
	/**
	 * The triggers this function owns. A trigger runs only when the switch of a function
	 * that lists it is on. Functions list the same trigger (same id, identical content)
	 * only when their trigger is identical; they then share one idempotency key.
	 */
	triggers: z.array(triggerSchema).min(1),
	/**
	 * Functions whose triggers carry part of this function's meaning, recorded without this
	 * function's switch running them (12: "that is 8 and 27").
	 */
	covered_by: z.array(z.int().min(1).max(30)).optional(),
	needs: z.array(needSchema).min(1),
	channels: z.array(z.enum(CHANNELS)).min(1),
	/** The highest tier of the function's triggers. */
	tier: z.literal(TIERS),
	tier_reason: text,
	/**
	 * The highest tier of what the function's message invites a reply to ask for (null: the
	 * function sends nothing that invites a reply). A move or cancel is tier 3 and only ever
	 * becomes an owner task; the automation never performs it. Anything else a reply asks is
	 * handled by the kernel's own tools at their own tiers.
	 */
	reply_tier: z.literal(TIERS).nullable(),
	reply_handling: text,
	consent: z.strictObject({
		basis: z.enum(CONSENT_BASES),
		/** The consent record checked on every send, and what it lacks today. */
		record: text,
	}),
	/** Only counsel can settle these; nothing here is a legal answer. */
	legal_notes: z.array(
		z.strictObject({ question: text, status: z.literal("open_for_counsel") }),
	),
	switch: z.strictObject({
		key: z.string().regex(/^automations\.[a-z0-9_]+\.enabled$/),
		default: z.literal(false),
		note: text.optional(),
	}),
	dry_run_output: text,
	proofs: z.array(proofSchema).min(1),
	provable_without_owner: z.strictObject({
		logic: z.boolean(),
		live: z.boolean(),
		needs_owner: text,
	}),
	open_for_owner: z.array(openForOwnerSchema),
	refinements: z.array(refinementSchema),
};

export const automationFunctionSchema = z
	.strictObject({
		number: z.int().min(1).max(30),
		/** The name as it appears in the owner's list (plan section 2, "As listed"). */
		owner_name: text,
		...baseShape,
	})
	.refine((f) => f.status === "not_built" || f.code.length > 0, {
		message: "a built or partly built function names its code",
	});
export type AutomationFunction = z.infer<typeof automationFunctionSchema>;

/** Items the design places that are NOT among the owner's 30 (counted separately). */
export const extraItemSchema = z
	.strictObject({
		id: z.string().regex(/^[a-z_]+$/),
		name: text,
		outside_the_30: z.literal(true),
		source: text,
		...baseShape,
	})
	.refine((f) => f.status === "not_built" || f.code.length > 0, {
		message: "a built or partly built item names its code",
	});
export type ExtraItem = z.infer<typeof extraItemSchema>;
