import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	index,
	integer,
	jsonb,
	pgTable,
	primaryKey,
	text,
	timestamp,
	unique,
	uuid,
} from "drizzle-orm/pg-core";
import {
	PROPOSAL_SOURCES,
	PROPOSAL_STATES,
	SCHEDULE_KINDS,
	SCHEDULE_STATES,
	UNANSWERED_KINDS,
	UNANSWERED_STATES,
} from "../domain/owner_agent/day_vocabulary.js";
import { calls } from "./schema.js";

/*
 * The owner's day (lane ownerside): reminders and standing tasks, facts proposed for the
 * business file, and the questions the receptionist could not answer. Exported again from
 * schema.ts. Tables named owner_agent_... are closed to the runtime role (runtime_role.ts).
 */

const ts = (name: string) => timestamp(name, { withTimezone: true });
const oneOf = (values: readonly string[]) =>
	sql.raw(values.map((value) => `'${value}'`).join(", "));

/** A reminder fires once; a standing task starts a normal run each time. */
export const ownerAgentSchedules = pgTable(
	"owner_agent_schedules",
	{
		id: uuid("id").primaryKey(),
		kind: text("kind").notNull(),
		/** The owner's words. */
		text: text("text").notNull(),
		state: text("state").notNull().default("active"),
		timezone: text("timezone").notNull(),
		/** {days: [0 Sunday to 6], time: "HH:MM"}; null fires once. */
		repeat: jsonb("repeat").$type<{ days: number[]; time: string }>(),
		nextAt: ts("next_at"),
		lastFiredAt: ts("last_fired_at"),
		lastTaskId: uuid("last_task_id"),
		createdByTaskId: uuid("created_by_task_id"),
		createdAt: ts("created_at").notNull(),
		endedAt: ts("ended_at"),
	},
	(t) => [
		check(
			"owner_agent_schedules_kind_check",
			sql`${t.kind} in (${oneOf(SCHEDULE_KINDS)})`,
		),
		check(
			"owner_agent_schedules_state_check",
			sql`${t.state} in (${oneOf(SCHEDULE_STATES)})`,
		),
		check(
			"owner_agent_schedules_next_check",
			sql`(${t.state} = 'active') = (${t.nextAt} is not null)`,
		),
		check(
			"owner_agent_schedules_repeat_check",
			sql`(${t.kind} = 'standing') = (${t.repeat} is not null)`,
		),
		index("owner_agent_schedules_next_idx").on(t.state, t.nextAt),
	],
);

/** One row per firing: the primary key is what makes a second one impossible. */
export const ownerAgentScheduleFires = pgTable(
	"owner_agent_schedule_fires",
	{
		/** A schedule's id, or `briefing` or `debrief`. */
		scheduleKey: text("schedule_key").notNull(),
		/** The due instant, or the business day a briefing is for. */
		dueKey: text("due_key").notNull(),
		firedAt: ts("fired_at").notNull(),
	},
	(t) => [primaryKey({ columns: [t.scheduleKey, t.dueKey] })],
);

/** A question the receptionist had no answer to. The caller's own words stay in call_turns. */
export const unansweredQuestions = pgTable(
	"unanswered_questions",
	{
		id: uuid("id").primaryKey(),
		kind: text("kind").notNull(),
		dedupeKey: text("dedupe_key").notNull(),
		/** A topic's name, a job type, a place or a product, as recorded. */
		label: text("label").notNull(),
		state: text("state").notNull().default("open"),
		firstAt: ts("first_at").notNull(),
		lastAt: ts("last_at").notNull(),
		proposalId: uuid("proposal_id"),
	},
	(t) => [
		unique("unanswered_questions_key").on(t.kind, t.dedupeKey),
		check(
			"unanswered_questions_kind_check",
			sql`${t.kind} in (${oneOf(UNANSWERED_KINDS)})`,
		),
		check(
			"unanswered_questions_state_check",
			sql`${t.state} in (${oneOf(UNANSWERED_STATES)})`,
		),
	],
);

/** Each record that asked it, once. The count is the number of these rows. */
export const unansweredHits = pgTable(
	"unanswered_hits",
	{
		sourceKind: text("source_kind").notNull(),
		sourceId: uuid("source_id").notNull(),
		questionId: uuid("question_id")
			.notNull()
			.references(() => unansweredQuestions.id),
		callId: uuid("call_id").references(() => calls.id),
		at: ts("at").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.sourceKind, t.sourceId] }),
		check(
			"unanswered_hits_source_check",
			sql`${t.sourceKind} in ('tool', 'lead_service', 'lead_area')`,
		),
		index("unanswered_hits_question_idx").on(t.questionId),
	],
);

export const WEBSITE_IMPORT_STATES = ["done", "failed"] as const;

/**
 * One reading of the owner's website for setup (migration 0025, D-164): which address, which
 * pages were read, how many facts were proposed, or why it failed (a fixed word). The facts
 * themselves are proposals below, each with the page and the words it came from.
 */
export const websiteImports = pgTable(
	"website_imports",
	{
		id: uuid("id").primaryKey(),
		/** The address the owner gave, as read (https, no login). */
		address: text("address").notNull(),
		state: text("state").notNull(),
		/** A fixed word for a failure, or for what limited a reading that worked. */
		outcome: text("outcome"),
		/** The pages read: [{ url, words }], at most the import's page cap. */
		pagesJson: jsonb("pages_json").notNull(),
		facts: integer("facts").notNull(),
		/** A model pointed at words too (ONBOARD_MODEL_READ=on); its pointers were checked. */
		usedModel: boolean("used_model").notNull(),
		startedAt: ts("started_at").notNull(),
		finishedAt: ts("finished_at").notNull(),
	},
	(t) => [
		check(
			"website_imports_state_check",
			sql`${t.state} in (${oneOf(WEBSITE_IMPORT_STATES)})`,
		),
		check(
			"website_imports_outcome_check",
			sql`${t.outcome} is null or ${t.outcome} ~ '^[a-z_]{1,40}$'`,
		),
		check(
			"website_imports_address_check",
			sql`char_length(${t.address}) between 9 and 300 and ${t.address} like 'https://%'`,
		),
		check("website_imports_facts_check", sql`${t.facts} >= 0`),
		index("website_imports_started_idx").on(t.startedAt),
	],
);

/** A value proposed for the business file. Only the owner's yes to it writes the file. */
export const factProposals = pgTable(
	"fact_proposals",
	{
		id: uuid("id").primaryKey(),
		/** Dotted path in the business file, such as business.name. */
		path: text("path").notNull(),
		/** The exact value, canonical JSON; "null" unsets. */
		valueJson: text("value_json").notNull(),
		/** The owner's own words. */
		words: text("words").notNull(),
		source: text("source").notNull(),
		/** Q-01 and so on, when an open question asks for it. */
		openQuestion: text("open_question"),
		unansweredId: uuid("unanswered_id").references(
			() => unansweredQuestions.id,
		),
		state: text("state").notNull().default("proposed"),
		createdAt: ts("created_at").notNull(),
		decidedAt: ts("decided_at"),
		/** SHA-256 of the file version it became part of. */
		fileSha256: text("file_sha256"),
		/** From the website (D-164): the page the words were on; `words` are those words. */
		sourceUrl: text("source_url"),
		importId: uuid("import_id").references(() => websiteImports.id),
	},
	(t) => [
		check(
			"fact_proposals_state_check",
			sql`${t.state} in (${oneOf(PROPOSAL_STATES)})`,
		),
		check(
			"fact_proposals_source_check",
			sql`${t.source} in (${oneOf(PROPOSAL_SOURCES)})`,
		),
		check(
			"fact_proposals_website_check",
			sql`(${t.source} = 'website') = (${t.sourceUrl} is not null and ${t.importId} is not null)`,
		),
		check(
			"fact_proposals_confirmed_check",
			sql`(${t.state} = 'confirmed') = (${t.fileSha256} is not null)`,
		),
		index("fact_proposals_state_idx").on(t.state, t.createdAt),
	],
);
