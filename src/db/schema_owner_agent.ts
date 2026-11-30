import { sql } from "drizzle-orm";
import {
	bigint,
	check,
	index,
	integer,
	jsonb,
	pgTable,
	smallint,
	text,
	timestamp,
	unique,
	uuid,
} from "drizzle-orm/pg-core";
import {
	OWNER_APPROVAL_STATES,
	OWNER_EVENT_KINDS,
	OWNER_QUESTION_STATES,
	OWNER_RUN_STATES,
	OWNER_SKILL_STATES,
	OWNER_STEP_KINDS,
	OWNER_TASK_SOURCES,
} from "../domain/owner_agent/vocabulary.js";

/*
 * The owner agent's durable record (migration 0010): what the owner asked, every model turn
 * and tool call, and every approval. Exported again from schema.ts. Not the owner tool server
 * specification's `approvals` table, which is not built.
 */

const ts = (name: string) => timestamp(name, { withTimezone: true });
const oneOf = (values: readonly string[]) =>
	sql.raw(values.map((value) => `'${value}'`).join(", "));

export const ownerAgentTasks = pgTable(
	"owner_agent_tasks",
	{
		id: uuid("id").primaryKey(),
		/** Tasks typed one after another in one chat share it. */
		conversationId: uuid("conversation_id").notNull(),
		source: text("source").notNull(),
		request: text("request").notNull(),
		state: text("state").notNull().default("running"),
		/** The process that runs it; another takes it over only when it falls silent. */
		runnerId: text("runner_id").notNull(),
		heartbeatAt: ts("heartbeat_at").notNull(),
		stopRequestedAt: ts("stop_requested_at"),
		/** Model turns and tokens over every run of the task: the cost budget. */
		turnCount: integer("turn_count").notNull().default(0),
		inputTokens: integer("input_tokens").notNull().default(0),
		outputTokens: integer("output_tokens").notNull().default(0),
		finalText: text("final_text"),
		errorCode: text("error_code"),
		createdAt: ts("created_at").notNull(),
		finishedAt: ts("finished_at"),
	},
	(t) => [
		check(
			"owner_agent_tasks_state_check",
			sql`${t.state} in (${oneOf(OWNER_RUN_STATES)})`,
		),
		check(
			"owner_agent_tasks_source_check",
			sql`${t.source} in (${oneOf(OWNER_TASK_SOURCES)})`,
		),
		index("owner_agent_tasks_created_idx").on(t.createdAt),
	],
);

/** The stockpile: an agent the orchestrator can use again. */
export const ownerAgentSpecialists = pgTable(
	"owner_agent_specialists",
	{
		id: uuid("id").primaryKey(),
		name: text("name").notNull(),
		purpose: text("purpose").notNull(),
		instructions: text("instructions").notNull(),
		/** Owner tool names; anything not in the owner registry is dropped when it runs. */
		tools: jsonb("tools").$type<string[]>().notNull(),
		/** Content hashes of approved skills. */
		skills: jsonb("skills").$type<string[]>().notNull(),
		useCount: integer("use_count").notNull().default(0),
		lastUsedAt: ts("last_used_at"),
		createdByTaskId: uuid("created_by_task_id"),
		createdAt: ts("created_at").notNull(),
	},
	(t) => [unique("owner_agent_specialists_name_key").on(t.name)],
);

/** One agent at work: the orchestrator (no parent) or a specialist it dispatched. */
export const ownerAgentRuns = pgTable(
	"owner_agent_runs",
	{
		id: uuid("id").primaryKey(),
		taskId: uuid("task_id")
			.notNull()
			.references(() => ownerAgentTasks.id),
		parentRunId: uuid("parent_run_id"),
		/** The dispatch that started it: after a restart the same call finds the same run. */
		parentToolCallId: text("parent_tool_call_id"),
		parentIndex: integer("parent_index"),
		specialistId: uuid("specialist_id").references(
			() => ownerAgentSpecialists.id,
		),
		title: text("title").notNull(),
		brief: text("brief").notNull(),
		state: text("state").notNull().default("running"),
		stepCount: integer("step_count").notNull().default(0),
		turnCount: integer("turn_count").notNull().default(0),
		tokens: integer("tokens").notNull().default(0),
		/** Milliseconds worked, waiting for the owner excluded: the time budget. */
		activeMs: integer("active_ms").notNull().default(0),
		resultText: text("result_text"),
		errorCode: text("error_code"),
		createdAt: ts("created_at").notNull(),
		finishedAt: ts("finished_at"),
	},
	(t) => [
		check(
			"owner_agent_runs_state_check",
			sql`${t.state} in (${oneOf(OWNER_RUN_STATES)})`,
		),
		unique("owner_agent_runs_dispatch_key").on(
			t.parentRunId,
			t.parentToolCallId,
			t.parentIndex,
		),
		index("owner_agent_runs_task_idx").on(t.taskId),
	],
);

/** A run's working memory. `messages` is the checkpoint a restart resumes from. */
export const ownerAgentSessions = pgTable(
	"owner_agent_sessions",
	{
		id: uuid("id").primaryKey(),
		runId: uuid("run_id")
			.notNull()
			.references(() => ownerAgentRuns.id),
		seq: integer("seq").notNull(),
		priorSessionId: uuid("prior_session_id"),
		compactions: integer("compactions").notNull().default(0),
		/** Written by the prior session; a recollection, never authority. */
		handover: text("handover"),
		messages: jsonb("messages").notNull(),
		createdAt: ts("created_at").notNull(),
		closedAt: ts("closed_at"),
	},
	(t) => [unique("owner_agent_sessions_run_seq_key").on(t.runId, t.seq)],
);

export const ownerAgentSteps = pgTable(
	"owner_agent_steps",
	{
		id: uuid("id").primaryKey(),
		taskId: uuid("task_id")
			.notNull()
			.references(() => ownerAgentTasks.id),
		runId: uuid("run_id")
			.notNull()
			.references(() => ownerAgentRuns.id),
		seq: integer("seq").notNull(),
		kind: text("kind").notNull(),
		toolName: text("tool_name"),
		toolCallId: text("tool_call_id"),
		text: text("text"),
		args: jsonb("args"),
		result: jsonb("result"),
		createdAt: ts("created_at").notNull(),
	},
	(t) => [
		unique("owner_agent_steps_run_seq_key").on(t.runId, t.seq),
		index("owner_agent_steps_task_idx").on(t.taskId),
		check(
			"owner_agent_steps_kind_check",
			sql`${t.kind} in (${oneOf(OWNER_STEP_KINDS)})`,
		),
	],
);

/** A question to the owner. It waits for ever; silence is never a yes. */
export const ownerAgentQuestions = pgTable(
	"owner_agent_questions",
	{
		id: uuid("id").primaryKey(),
		taskId: uuid("task_id")
			.notNull()
			.references(() => ownerAgentTasks.id),
		runId: uuid("run_id")
			.notNull()
			.references(() => ownerAgentRuns.id),
		toolCallId: text("tool_call_id").notNull(),
		question: text("question").notNull(),
		state: text("state").notNull().default("open"),
		answer: text("answer"),
		answeredVia: text("answered_via"),
		answeredAt: ts("answered_at"),
		/** When the answer reached the asking run. */
		deliveredAt: ts("delivered_at"),
		createdAt: ts("created_at").notNull(),
	},
	(t) => [
		check(
			"owner_agent_questions_state_check",
			sql`${t.state} in (${oneOf(OWNER_QUESTION_STATES)})`,
		),
		unique("owner_agent_questions_call_key").on(t.runId, t.toolCallId),
	],
);

/** The owner's event stream, in order; the page and the voice client read it by id. */
export const ownerAgentEvents = pgTable(
	"owner_agent_events",
	{
		id: bigint("id", { mode: "number" })
			.primaryKey()
			.generatedAlwaysAsIdentity(),
		/** Null: a reminder or a briefing belongs to no task. */
		taskId: uuid("task_id"),
		runId: uuid("run_id"),
		kind: text("kind").notNull(),
		/** The question or approval it is about. */
		refId: uuid("ref_id"),
		speak: text("speak").notNull(),
		createdAt: ts("created_at").notNull(),
	},
	(t) => [
		check(
			"owner_agent_events_kind_check",
			sql`${t.kind} in (${oneOf(OWNER_EVENT_KINDS)})`,
		),
	],
);

export const ownerAgentSkills = pgTable(
	"owner_agent_skills",
	{
		id: uuid("id").primaryKey(),
		name: text("name").notNull(),
		source: text("source").notNull(),
		description: text("description").notNull(),
		/** Hash of every file's path and bytes: the thing the owner approves. */
		contentSha256: text("content_sha256").notNull(),
		findings: jsonb("findings").notNull(),
		state: text("state").notNull().default("quarantined"),
		createdAt: ts("created_at").notNull(),
		decidedAt: ts("decided_at"),
	},
	(t) => [
		unique("owner_agent_skills_hash_key").on(t.contentSha256),
		check(
			"owner_agent_skills_state_check",
			sql`${t.state} in (${oneOf(OWNER_SKILL_STATES)})`,
		),
	],
);

export const ownerAgentApprovals = pgTable(
	"owner_agent_approvals",
	{
		id: uuid("id").primaryKey(),
		taskId: uuid("task_id")
			.notNull()
			.references(() => ownerAgentTasks.id),
		runId: uuid("run_id")
			.notNull()
			.references(() => ownerAgentRuns.id),
		toolCallId: text("tool_call_id").notNull(),
		action: text("action").notNull(),
		/** The exact bytes approved (canonicalJson), never reformatted by a jsonb column. */
		payloadText: text("payload_text").notNull(),
		/** approvalHash (src/domain/approvals/hash.ts), 16 hexadecimal characters. */
		payloadHash: text("payload_hash").notNull(),
		/** SHA-256 of payload_text: the hash that stands alone (OW-31). */
		payloadSha256: text("payload_sha256").notNull(),
		/** Written by code from the tool's name and arguments, never by the model. */
		summary: text("summary").notNull(),
		requestedById: text("requested_by_id").notNull(),
		state: text("state").notNull().default("open"),
		createdAt: ts("created_at").notNull(),
		expiresAt: ts("expires_at").notNull(),
		decidedAt: ts("decided_at"),
		decidedBy: text("decided_by"),
		decidedVia: text("decided_via"),
		resultCode: text("result_code"),
		/** Set once, when the approved act starts. */
		executedAt: ts("executed_at"),
		/**
		 * 0 auto, 1 spoken yes, 2 the paired phone's signature, 3 at the Mac only (D-142;
		 * src/domain/owner_agent/approval_tiers.ts). Rows from before migration 0020 are 1.
		 */
		tier: smallint("tier").notNull().default(1),
		/** 128-bit random hex; part of the bytes the phone signs (D-143). */
		nonce: text("nonce"),
	},
	(t) => [
		check(
			"owner_agent_approvals_state_check",
			sql`${t.state} in (${oneOf(OWNER_APPROVAL_STATES)})`,
		),
		check("owner_agent_approvals_tier_check", sql`${t.tier} between 0 and 3`),
		unique("owner_agent_approvals_call_key").on(t.runId, t.toolCallId),
		index("owner_agent_approvals_task_idx").on(t.taskId),
	],
);
