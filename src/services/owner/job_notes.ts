import { desc, eq } from "drizzle-orm";
import { jobs, ownerJobNotes } from "../../db/schema.js";
import { JOB_NOTE_MAX, JOB_NOTE_SOURCES } from "../../db/schema_field.js";
import { redactCardNumbers } from "../../domain/safety/index.js";
import { isUuid, type ServiceDeps } from "../deps.js";

/*
 * The owner's own notes on a job, from the phone (lane field, D-168): typed, or said and heard by
 * the computer, then read and confirmed by him on the phone before they are sent here. Never shown
 * to a customer (job_events carry no free text for that reason). The words are kept as given,
 * trimmed; a card number is refused, never stored. Erased with the job's contact.
 */

export type JobNoteSource = (typeof JOB_NOTE_SOURCES)[number];

export interface JobNote {
	readonly id: string;
	readonly job_id: string;
	readonly body: string;
	readonly source: JobNoteSource;
	readonly created_at: Date;
}

export type AddJobNote =
	| { readonly ok: true; readonly value: JobNote }
	| {
			readonly ok: false;
			readonly code: "not_found" | "empty" | "too_long" | "bad_words";
	  };

const isSource = (s: string): s is JobNoteSource =>
	(JOB_NOTE_SOURCES as readonly string[]).includes(s);

/** Control characters other than a line break or a tab are never kept. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the point is to find them
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export async function addJobNote(
	deps: ServiceDeps,
	input: {
		readonly job_id: string;
		readonly body: string;
		readonly source: JobNoteSource;
		readonly device_id: string | null;
	},
): Promise<AddJobNote> {
	const body = input.body.trim();
	if (body.length === 0) return { ok: false, code: "empty" };
	if (body.length > JOB_NOTE_MAX) return { ok: false, code: "too_long" };
	if (CONTROL.test(body) || redactCardNumbers(body).redactions > 0)
		return { ok: false, code: "bad_words" };
	if (!isUuid(input.job_id)) return { ok: false, code: "not_found" };
	const [job] = await deps.db
		.select({ id: jobs.id })
		.from(jobs)
		.where(eq(jobs.id, input.job_id))
		.limit(1);
	if (job === undefined) return { ok: false, code: "not_found" };
	const note = {
		id: deps.ids.uuid(),
		jobId: job.id,
		body,
		source: input.source,
		deviceId: input.device_id,
		createdAt: deps.clock.now(),
	};
	await deps.db.insert(ownerJobNotes).values(note);
	return {
		ok: true,
		value: {
			id: note.id,
			job_id: note.jobId,
			body,
			source: input.source,
			created_at: note.createdAt,
		},
	};
}

/** A job's notes, newest first, at most 200. Unknown job: none. */
export async function jobNotes(
	deps: ServiceDeps,
	job_id: string,
): Promise<JobNote[]> {
	if (!isUuid(job_id)) return [];
	const rows = await deps.db
		.select()
		.from(ownerJobNotes)
		.where(eq(ownerJobNotes.jobId, job_id))
		.orderBy(desc(ownerJobNotes.createdAt), desc(ownerJobNotes.id))
		.limit(200);
	return rows.map((r) => ({
		id: r.id,
		job_id: r.jobId,
		body: r.body,
		source: isSource(r.source) ? r.source : "typed",
		created_at: r.createdAt,
	}));
}
