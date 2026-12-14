import { sql } from "drizzle-orm";
import {
	check,
	index,
	integer,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uuid,
} from "drizzle-orm/pg-core";
import { jobs } from "./schema_jobs.js";
import { ownerAgentPhoneDevices } from "./schema_phone.js";

/*
 * The owner's phone in the field (migration 0029, lane field, D-168). The replay keys are named owner_agent_phone_... so that
 * neither runtime role may read or write them (statement 9 of src/db/runtime_role.ts): only the
 * owner's phone API reaches them; the job notes are owner_job_notes, which the public role may not
 * touch (PUBLIC_NO_ACCESS_NAMES) and the office reads and writes. Exported again from schema.ts.
 *
 * - phone_idempotency: one row per `Idempotency-Key` a paired phone sent on a safe action (a job
 *   note or photo, a task closed, stock taken in, a draft, an alert acknowledged). A retry with the
 *   same key gets the first answer back and does nothing again. Only a 2xx answer is kept (4xx and
 *   5xx mean nothing was done, so the row goes and a retry is judged afresh). The answer holds ids
 *   and fixed words only. Rows older than seven days are deleted as new ones come in.
 * - job_notes: what the owner wrote or said about a job from the phone (typed, or heard and then
 *   confirmed by him). Never shown to a customer; erased with the job's contact.
 */

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const IDEMPOTENCY_STATES = ["running", "done"] as const;
export const JOB_NOTE_SOURCES = ["typed", "voice"] as const;
/** The longest job note kept. */
export const JOB_NOTE_MAX = 2000;
/** The longest answer kept for a replay. */
export const IDEMPOTENT_RESPONSE_MAX = 4000;

export const ownerAgentPhoneIdempotency = pgTable(
	"owner_agent_phone_idempotency",
	{
		deviceId: uuid("device_id")
			.notNull()
			.references(() => ownerAgentPhoneDevices.id),
		key: text("key").notNull(),
		/** The route's pattern and method (`POST /m/v1/jobs/:id/notes`), never the address asked. */
		route: text("route").notNull(),
		/** SHA-256 of the method, route, parameters and body: a key sent again with other words is refused. */
		requestSha256: text("request_sha256").notNull(),
		state: text("state").notNull(),
		status: integer("status"),
		response: text("response"),
		createdAt: ts("created_at").notNull(),
		finishedAt: ts("finished_at"),
	},
	(t) => [
		primaryKey({
			name: "owner_agent_phone_idempotency_pkey",
			columns: [t.deviceId, t.key],
		}),
		check(
			"owner_agent_phone_idempotency_key_check",
			sql`${t.key} ~ '^[A-Za-z0-9_-]{16,64}$'`,
		),
		check(
			"owner_agent_phone_idempotency_route_check",
			sql`char_length(${t.route}) between 1 and 120`,
		),
		check(
			"owner_agent_phone_idempotency_sha_check",
			sql`${t.requestSha256} ~ '^[0-9a-f]{64}$'`,
		),
		check(
			"owner_agent_phone_idempotency_state_check",
			sql`${t.state} in ('running', 'done') and (${t.state} = 'done') = (${t.status} is not null and ${t.response} is not null and ${t.finishedAt} is not null)`,
		),
		check(
			"owner_agent_phone_idempotency_status_check",
			sql`${t.status} is null or ${t.status} between 200 and 299`,
		),
		check(
			"owner_agent_phone_idempotency_response_check",
			sql`${t.response} is null or char_length(${t.response}) <= 4000`,
		),
		index("owner_agent_phone_idempotency_created_idx").on(t.createdAt),
	],
);

export const ownerJobNotes = pgTable(
	"owner_job_notes",
	{
		id: uuid("id").primaryKey(),
		jobId: uuid("job_id")
			.notNull()
			.references(() => jobs.id),
		body: text("body").notNull(),
		source: text("source").notNull(),
		/** The paired phone it came from; null when written elsewhere. */
		deviceId: uuid("device_id").references(() => ownerAgentPhoneDevices.id),
		createdAt: ts("created_at").notNull(),
	},
	(t) => [
		check(
			"owner_job_notes_body_check",
			sql`char_length(${t.body}) between 1 and 2000`,
		),
		check(
			"owner_job_notes_source_check",
			sql`${t.source} in ('typed', 'voice')`,
		),
		index("owner_job_notes_job_idx").on(t.jobId, t.createdAt),
	],
);
