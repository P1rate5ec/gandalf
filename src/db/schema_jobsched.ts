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
import { jobs } from "./schema_jobs.js";

/*
 * A job's checklist and the time worked on it (migration 0032, lane jobsched, D-185, D-186). The
 * owner's own records: named owner_job_... and listed in PUBLIC_NO_ACCESS_NAMES, so the public
 * role may not touch them (src/db/runtime_role_check.ts); the office and the owner's phone API
 * read and write them. Exported again from schema.ts.
 *
 * The limits (a line's length, lines per job, who may be a worker) are in src/domain/jobs/work.ts.
 *
 * - checklist_items: what is to be done on one job, in the owner's order. Nothing is deleted (the
 *   office role holds no DELETE): a removed item keeps its row with `removed_at`. The words are the
 *   owner's about a customer's job: blanked when the job's contact is erased.
 * - checklist_templates: one list of lines per job type. A job's type is its `service_id` (a key
 *   of the owner's service list); the lines are the ones the owner saved from a job, never made up.
 * - time_entries: one stretch of work on a job, clocked in and out, in UTC. `worker` is who: only
 *   'owner' today, because there is no crew or staff record yet (FL-392). One entry at most runs at
 *   a time per worker. A removed entry keeps its row; every change is in audit_events.
 */

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const ownerJobChecklistItems = pgTable(
	"owner_job_checklist_items",
	{
		id: uuid("id").primaryKey(),
		jobId: uuid("job_id")
			.notNull()
			.references(() => jobs.id),
		label: text("label").notNull(),
		/** The order shown: ascending; set anew for every line when the owner reorders. */
		position: integer("position").notNull(),
		doneAt: ts("done_at"),
		removedAt: ts("removed_at"),
		createdAt: ts("created_at").notNull(),
		updatedAt: ts("updated_at").notNull(),
	},
	(t) => [
		check(
			"owner_job_checklist_items_label_check",
			sql`char_length(${t.label}) between 1 and 200`,
		),
		check("owner_job_checklist_items_position_check", sql`${t.position} >= 0`),
		index("owner_job_checklist_items_job_idx").on(t.jobId, t.position),
	],
);

export const ownerJobChecklistTemplates = pgTable(
	"owner_job_checklist_templates",
	{
		/** The job type: a key of the owner's service list, as on jobs.service_id. */
		serviceId: text("service_id").primaryKey(),
		labels: jsonb("labels").$type<string[]>().notNull(),
		updatedAt: ts("updated_at").notNull(),
	},
	(t) => [
		check(
			"owner_job_checklist_templates_service_check",
			sql`char_length(${t.serviceId}) between 1 and 200`,
		),
		check(
			"owner_job_checklist_templates_labels_check",
			sql`jsonb_typeof(${t.labels}) = 'array'`,
		),
	],
);

export const ownerJobTimeEntries = pgTable(
	"owner_job_time_entries",
	{
		id: uuid("id").primaryKey(),
		jobId: uuid("job_id")
			.notNull()
			.references(() => jobs.id),
		worker: text("worker").notNull(),
		startedAt: ts("started_at").notNull(),
		/** Null while the clock runs. */
		endedAt: ts("ended_at"),
		/** When the owner last changed the times by hand; null when they are as clocked. */
		editedAt: ts("edited_at"),
		removedAt: ts("removed_at"),
		createdAt: ts("created_at").notNull(),
		updatedAt: ts("updated_at").notNull(),
	},
	(t) => [
		check("owner_job_time_entries_worker_check", sql`${t.worker} = 'owner'`),
		check(
			"owner_job_time_entries_order_check",
			sql`${t.endedAt} is null or ${t.endedAt} >= ${t.startedAt}`,
		),
		uniqueIndex("owner_job_time_entries_one_running_idx")
			.on(t.worker)
			.where(sql`${t.endedAt} is null and ${t.removedAt} is null`),
		index("owner_job_time_entries_job_idx").on(t.jobId, t.startedAt),
	],
);
