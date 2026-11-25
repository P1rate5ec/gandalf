import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { ReplyJudgeStep } from "../adapters/reply_judge/scripted.js";
import { REPLY_VERDICTS } from "../domain/confirmation/index.js";
import {
	MAX_AMOUNT_MINOR_UNITS,
	MAX_QUANTITY,
} from "../domain/pricing/index.js";

/**
 * Conversation fixture format (tests/e2e/fixtures/*.yaml, documented in
 * tests/e2e/README.md). A fixture seeds a fresh database, plays a caller script
 * through CallSession, feeds a scripted model one step per model call, and checks
 * the end state in the real database.
 *
 * Substitutions inside model steps (resolved against the request the model receives):
 * - "$last_confirmation_id": data.confirmation_id of the newest tool result that has one.
 * - "$slot:N": starts_at of the Nth slot (1-based) of the newest find_appointment_slots result.
 * - "$confirmation_id:N": the Nth (1-based, in order of appearance) confirmation_id in tool results, so a
 *   model can try to reuse an earlier, superseded confirmation.
 * - "$seeded_appointment_id:N": the id of the Nth seeded appointment (setup.appointments order).
 *
 * A model step's `say` is the model's own text. Tools speak for themselves (K-02): the
 * server speaks a tool's words, so `say: ""` is a model that adds nothing after a tool
 * spoke. The old `say: "$last_say"` substitution is refused.
 */

const LAST_SAY_REMOVED =
	"$last_say was removed: tools speak for themselves (K-02)";

const e164 = z.string().regex(/^\+[1-9]\d{6,14}$/);
const instant = z.iso.datetime({ offset: true });

const productSchema = z.strictObject({
	sku: z.string().min(1),
	name: z.string().min(1),
	description: z.string().optional(),
	category: z.string().optional(),
	// D-026: a seed value shares the money and quantity limits, so it is refused here,
	// at its path, never by the database on insert.
	list_price_cents: z
		.int()
		.min(0)
		.max(MAX_AMOUNT_MINOR_UNITS)
		.nullable()
		.optional(),
	currency: z
		.string()
		.regex(/^[A-Z]{3}$/)
		.optional(),
	quantity_on_hand: z.int().max(MAX_QUANTITY).nullable().optional(),
	is_active: z.boolean().default(true),
});

const contactSchema = z.strictObject({
	full_name: z.string().optional(),
	phone_e164: e164.optional(),
	email: z.string().optional(),
	/** Stamp name, phone and email as verified at seed time. */
	verified: z.boolean().default(true),
});

const appointmentSchema = z.strictObject({
	/** Phone of a seeded contact. */
	contact_phone_e164: e164,
	starts_at: instant,
	minutes: z.int().positive().default(60),
	purpose: z.string().optional(),
	resource_id: z.string().default("primary"),
	/** The number given at booking; a caller who says it on this call proves the visit. */
	visit_number: z
		.string()
		.regex(/^[1-9]\d{7}$/)
		.optional(),
});

const negotiationPolicySchema = z.strictObject({
	version: z.int().positive().default(1),
	/** Stored as the active, owner-approved policy; validated by the pricing domain at use. */
	rules: z.unknown(),
	approved_by: z.string().default("fixture owner"),
});

const stepSchema = z.union([
	z.strictObject({
		caller: z.string(),
		confidence: z.number().min(0).max(1).optional(),
	}),
	z.strictObject({ dtmf: z.string().regex(/^[0-9*#]+$/) }),
	z.strictObject({ silence: z.literal(true) }),
	z.strictObject({ interrupt: z.strictObject({ spoken: z.string() }) }),
	z.strictObject({ transfer_result: z.enum(["connected", "failed"]) }),
	z.strictObject({ outage: z.enum(["database_down", "database_up"]) }),
	z.strictObject({ advance_seconds: z.number().positive() }),
	z.strictObject({ hangup: z.literal(true) }),
]);

const modelStepSchema = z
	.union([
		z.strictObject({
			error: z.enum([
				"timeout",
				"rate_limit",
				"unavailable",
				"invalid_response",
			]),
		}),
		z
			.strictObject({
				say: z.string().optional(),
				tools: z
					.array(
						z.strictObject({ name: z.string(), args: z.unknown().default({}) }),
					)
					.optional(),
			})
			.refine(
				(step) => step.say !== undefined || (step.tools?.length ?? 0) > 0,
				{
					message: "a model step needs say, tools or error",
				},
			),
	])
	.superRefine((step, ctx) => {
		if ("say" in step && step.say === "$last_say")
			ctx.addIssue({
				code: "custom",
				path: ["say"],
				message: LAST_SAY_REMOVED,
			});
	});

/** One scripted reply-judge call (K-04); the shapes of ScriptedReplyJudge. */
const replyJudgeStepSchema: z.ZodType<ReplyJudgeStep> = z.lazy(() =>
	z.union([
		z.enum(REPLY_VERDICTS),
		z.strictObject({ answer: z.string() }),
		z.strictObject({ fail: z.literal(true) }),
		z.strictObject({ throw: z.literal(true) }),
		z.strictObject({ hang: z.literal(true) }),
		z.strictObject({
			delay_ms: z.int().positive(),
			// biome-ignore lint/suspicious/noThenProperty: the ReplyJudgeStep shape (`then`) is pinned by the brief
			then: replyJudgeStepSchema,
		}),
	]),
);

const recordExpectation = z.union([
	z.array(z.record(z.string(), z.unknown())),
	z.strictObject({
		count: z.int().min(0).optional(),
		match: z.array(z.record(z.string(), z.unknown())).default([]),
		/** No row may match any of these partial rows. */
		none: z.array(z.record(z.string(), z.unknown())).default([]),
	}),
]);

export const RECORD_TABLES = [
	"contacts",
	"leads",
	"appointments",
	"tasks",
	"product_requests",
	"negotiation_events",
	"outbound_messages",
	"call_turns",
	"job_sites",
	"pending_actions",
	"audit_events",
	"products",
] as const;
export type RecordTable = (typeof RECORD_TABLES)[number];

export const fixtureSchema = z.strictObject({
	name: z.string().regex(/^[a-z][a-z0-9_]*$/),
	description: z.string().min(1),
	covers: z.array(z.string().regex(/^(R|AC|T|K)-\d{1,2}$/)).min(1),
	setup: z
		.strictObject({
			business: z.record(z.string(), z.unknown()).optional(),
			caller: z
				.strictObject({ from_e164: e164.nullable().optional() })
				.prefault({}),
			products: z.array(productSchema).default([]),
			negotiation_policy: negotiationPolicySchema.optional(),
			contacts: z.array(contactSchema).default([]),
			appointments: z.array(appointmentSchema).default([]),
			now: instant.optional(),
		})
		.prefault({}),
	script: z.array(stepSchema).min(1),
	model: z.array(modelStepSchema).default([]),
	/** The reply judge's script (K-04): one step per reply-check model call. */
	reply_judge: z.array(replyJudgeStepSchema).default([]),
	/**
	 * The simulated voice transport (K-07). With `reports_spoken` (the default) the runner
	 * reports each turn before the next input and fails the run when one is missing or
	 * refused; `false` plays a transport that never reports.
	 */
	transport: z
		.strictObject({ reports_spoken: z.boolean().default(true) })
		.prefault({}),
	expect: z
		.strictObject({
			end_reason: z.string().optional(),
			spoken_includes: z.array(z.string()).default([]),
			spoken_excludes: z.array(z.string()).default([]),
			llm_calls: z.int().min(0).optional(),
			/** Exact number of reply judge calls (K-04). */
			reply_judge_calls: z.int().min(0).optional(),
			llm_requests_exclude: z.array(z.string()).default([]),
			/** Substrings that must appear in the JSON of the model requests (the mirror of llm_requests_exclude). */
			llm_requests_include: z.array(z.string()).default([]),
			/** Substrings of the JSON of the actions (transfer, hangup, ...) the session emitted to the transport. */
			actions_include: z.array(z.string()).default([]),
			actions_exclude: z.array(z.string()).default([]),
			records: z
				.partialRecord(z.enum(RECORD_TABLES), recordExpectation)
				.default({}),
			audit_includes: z.array(z.string()).default([]),
			audit_excludes: z.array(z.string()).default([]),
			spool_records: z.int().min(0).optional(),
		})
		.prefault({}),
});

export type Fixture = z.output<typeof fixtureSchema>;
export type ScriptStep = Fixture["script"][number];
export type ModelStep = Fixture["model"][number];

export class FixtureError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "FixtureError";
	}
}

export function parseFixture(raw: unknown, source = "fixture"): Fixture {
	const parsed = fixtureSchema.safeParse(raw);
	if (parsed.success) return parsed.data;
	const issues = parsed.error.issues
		.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
		.join("; ");
	throw new FixtureError(`${source} is not a valid fixture: ${issues}`);
}

export function loadFixture(path: string): Fixture {
	let raw: unknown;
	try {
		raw = parseYaml(readFileSync(path, "utf8"));
	} catch (cause) {
		throw new FixtureError(`cannot read fixture ${path}`, { cause });
	}
	return parseFixture(raw, path);
}
