import { sql } from "drizzle-orm";
import {
	check,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
	unique,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import type { RoutineSchedule } from "../domain/recurring/schedule.js";
import {
	ROUTINE_STATES,
	ROUTINE_VIA,
	RUN_STATES,
	RUN_TRIGGERS,
} from "../domain/recurring/vocabulary.js";

/*
 * Routines (migration 0022, D-156): what the owner said once and confirmed, and each run of it.
 * Deliberately not named owner_agent_...: the clock and the inspection UI connect as the office
 * role (src/db/runtime_role.ts), which writes these and never the owner agent's own record. A run
 * becomes an owner-agent task only in the owner server, and every gated step of it still asks the
 * owner. The public runtime role reads them and writes nothing (owner-only tables). Exported again
 * from schema.ts.
 */

const ts = (name: string) => timestamp(name, { withTimezone: true });
const oneOf = (values: readonly string[]) =>
	sql.raw(values.map((value) => `'${value}'`).join(", "));

export const ownerRoutines = pgTable(
	"owner_routines",
	{
		id: uuid("id").primaryKey(),
		/** What to do each time, in the owner's words (card numbers removed before storing). */
		instruction: text("instruction").notNull(),
		/** The strict structure (src/domain/recurring/schedule.ts); never free text. */
		schedule: jsonb("schedule").$type<RoutineSchedule>().notNull(),
		/** The business zone the schedule's wall times are in, stored with it. */
		timezone: text("timezone").notNull(),
		/** The words the owner confirmed, written by code from the three fields above. */
		readBack: text("read_back").notNull(),
		state: text("state").notNull().default("active"),
		/** UTC. Set only while active. */
		nextRunAt: ts("next_run_at"),
		lastRunAt: ts("last_run_at"),
		createdVia: text("created_via").notNull(),
		createdAt: ts("created_at").notNull(),
		updatedAt: ts("updated_at").notNull(),
		deletedAt: ts("deleted_at"),
	},
	(t) => [
		check(
			"owner_routines_state_check",
			sql`${t.state} in (${oneOf(ROUTINE_STATES)})`,
		),
		check(
			"owner_routines_via_check",
			sql`${t.createdVia} in (${oneOf(ROUTINE_VIA)})`,
		),
		check(
			"owner_routines_next_check",
			sql`(${t.state} = 'active') = (${t.nextRunAt} is not null)`,
		),
		check(
			"owner_routines_deleted_check",
			sql`(${t.state} = 'deleted') = (${t.deletedAt} is not null)`,
		),
		check(
			"owner_routines_instruction_check",
			sql`length(${t.instruction}) between 1 and 500`,
		),
		index("owner_routines_next_idx").on(t.state, t.nextRunAt),
	],
);

export const ownerRoutineRuns = pgTable(
	"owner_routine_runs",
	{
		id: uuid("id").primaryKey(),
		routineId: uuid("routine_id")
			.notNull()
			.references(() => ownerRoutines.id),
		/** The scheduled instant it stands for, or when "run now" was asked. */
		dueAt: ts("due_at").notNull(),
		trigger: text("trigger").notNull(),
		/** Scheduled runs missed while nothing was running, folded into this one. */
		missed: integer("missed").notNull().default(0),
		state: text("state").notNull().default("due"),
		/** The owner-agent task carrying it out (owner_agent_tasks.id), once started. */
		taskId: uuid("task_id"),
		/** What the assistant said at the end, or why it did not run. */
		result: text("result"),
		createdAt: ts("created_at").notNull(),
		startedAt: ts("started_at"),
		finishedAt: ts("finished_at"),
	},
	(t) => [
		unique("owner_routine_runs_due_key").on(t.routineId, t.trigger, t.dueAt),
		// One live run per routine: a routine due again while its run waits is folded into it.
		uniqueIndex("owner_routine_runs_one_live")
			.on(t.routineId)
			.where(sql`${t.state} in ('due', 'running', 'waiting_approval')`),
		check(
			"owner_routine_runs_state_check",
			sql`${t.state} in (${oneOf(RUN_STATES)})`,
		),
		check(
			"owner_routine_runs_trigger_check",
			sql`${t.trigger} in (${oneOf(RUN_TRIGGERS)})`,
		),
		check("owner_routine_runs_missed_check", sql`${t.missed} >= 0`),
		check(
			"owner_routine_runs_task_check",
			sql`${t.state} in ('due', 'cancelled') or ${t.taskId} is not null`,
		),
		index("owner_routine_runs_routine_idx").on(t.routineId, t.createdAt),
		index("owner_routine_runs_state_idx").on(t.state),
	],
);
