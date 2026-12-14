import { sql } from "drizzle-orm";
import {
	check,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { estimates } from "./schema_office.js";

/*
 * Lane quotes (migration 0027, D-166). Exported again from schema.ts.
 *
 * - estimate_templates: the owner's saved starting points. Lines hold a price book code and a
 *   quantity, or a description and the owner's own unit price; a price book line is priced again
 *   from the price book each time a template is used (nothing is frozen). Owner only.
 * - estimate_answers: what a customer did on the estimate's link on the public site: accepted it
 *   (with the name they typed) or asked a question. The site (the public role) inserts only; each
 *   row names the exact version and the hash of what the customer was shown, and a keyed hash of
 *   the address it came from (never the address). One acceptance per version.
 * - estimate_answer_outcomes: what the owner's side made of an answer (applied to the estimate,
 *   or stale because the estimate changed since), and when the owner looked at it. Owner only.
 */

const ts = (name: string) => timestamp(name, { withTimezone: true });
const HEX64 = "^[0-9a-f]{64}$";

export const ESTIMATE_ANSWER_KINDS = ["accepted", "question"] as const;
export type EstimateAnswerKind = (typeof ESTIMATE_ANSWER_KINDS)[number];
export const ANSWER_OUTCOMES = ["applied", "stale", "question"] as const;
export type AnswerOutcome = (typeof ANSWER_OUTCOMES)[number];

export const estimateTemplates = pgTable(
	"estimate_templates",
	{
		id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
		name: text("name").notNull(),
		title: text("title").notNull(),
		terms: text("terms"),
		/** TemplateLine[] (src/services/office/quote_templates.ts). */
		lines: jsonb("lines").notNull(),
		createdAt: ts("created_at").notNull().defaultNow(),
		updatedAt: ts("updated_at").notNull().defaultNow(),
		/** Set aside by the owner; never listed again. */
		archivedAt: ts("archived_at"),
	},
	(t) => [
		check(
			"estimate_templates_name_check",
			sql`char_length(${t.name}) between 1 and 80`,
		),
		check(
			"estimate_templates_lines_check",
			sql`jsonb_typeof(${t.lines}) = 'array' and jsonb_array_length(${t.lines}) between 1 and 60`,
		),
		uniqueIndex("estimate_templates_name_key")
			.on(sql`lower(${t.name})`)
			.where(sql`${t.archivedAt} is null`),
	],
);

export const estimateAnswers = pgTable(
	"estimate_answers",
	{
		id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
		estimateId: uuid("estimate_id")
			.notNull()
			.references(() => estimates.id),
		version: integer("version").notNull(),
		/** SHA-256 of what the customer was shown (src/services/quotes/customer_view.ts). */
		versionHash: text("version_hash").notNull(),
		kind: text("kind").$type<EstimateAnswerKind>().notNull(),
		/** The name the customer typed to accept. */
		signerName: text("signer_name"),
		question: text("question"),
		/** HMAC-SHA256 of the visitor's address under the link key: comparable, not reversible. */
		addressHash: text("address_hash").notNull(),
		answeredAt: ts("answered_at").notNull(),
	},
	(t) => [
		check(
			"estimate_answers_kind_check",
			sql`${t.kind} in ('accepted', 'question')`,
		),
		check(
			"estimate_answers_words_check",
			sql`(${t.kind} = 'accepted') = (${t.signerName} is not null) and (${t.kind} = 'question') = (${t.question} is not null)`,
		),
		check(
			"estimate_answers_hash_check",
			sql`${t.versionHash} ~ ${sql.raw(`'${HEX64}'`)} and ${t.addressHash} ~ ${sql.raw(`'${HEX64}'`)}`,
		),
		check("estimate_answers_version_check", sql`${t.version} >= 1`),
		uniqueIndex("estimate_answers_accepted_key")
			.on(t.estimateId, t.version)
			.where(sql`${t.kind} = 'accepted'`),
		index("estimate_answers_estimate_idx").on(t.estimateId, t.answeredAt),
	],
);

export const estimateAnswerOutcomes = pgTable(
	"estimate_answer_outcomes",
	{
		answerId: uuid("answer_id")
			.primaryKey()
			.references(() => estimateAnswers.id),
		outcome: text("outcome").$type<AnswerOutcome>().notNull(),
		/** Why an acceptance did not apply, in the owner's words. */
		detail: text("detail"),
		settledAt: ts("settled_at").notNull(),
		seenAt: ts("seen_at"),
	},
	(t) => [
		check(
			"estimate_answer_outcomes_outcome_check",
			sql`${t.outcome} in ('applied', 'stale', 'question')`,
		),
	],
);
