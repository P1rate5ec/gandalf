import { and, desc, eq, isNull } from "drizzle-orm";
import { jobs, ownerJobTimeEntries } from "../../db/schema.js";
import {
	AHEAD_MS,
	CLOCK_IN_BACK_MS,
	secondsWorked,
	type TimeWorker,
} from "../../domain/jobs/work.js";
import {
	type DbOrTx,
	inTransaction,
	isUuid,
	type ServiceDeps,
} from "../deps.js";
import {
	auditOwner,
	done,
	type OwnerResult,
	refuse,
} from "../follow_ups/owner_common.js";

/*
 * Time worked on a job (lane jobsched, D-186): the owner clocks in and out; each stretch is one
 * entry, in UTC. The business's zone is applied only where a time is shown or typed. One clock
 * runs at a time. The owner may correct an entry's times or remove it; every clock in, clock out,
 * correction and removal is one row of the audit trail with what stood before and after (ids and
 * times only). Nothing is deleted: a removed entry keeps its row, out of the total.
 *
 * Who: the owner only. There is no crew or staff record in this system yet (FL-392), and none is
 * made up here; `worker` is on the row so that a named crew member can be added without rewriting
 * what was recorded.
 */

/** The only worker there is a record of. */
const WORKER: TimeWorker = "owner";

export interface TimeEntry {
	readonly id: string;
	readonly job_id: string;
	readonly started_at: Date;
	readonly ended_at: Date | null;
	/** Whether the owner changed its times by hand. */
	readonly edited: boolean;
}

export interface JobTime {
	readonly job_id: string;
	readonly worker: TimeWorker;
	readonly now: Date;
	/** The entry whose clock runs on this job. */
	readonly running: TimeEntry | null;
	/** The job the clock runs on, when it is another one. */
	readonly running_elsewhere: { readonly job_id: string } | null;
	/** The closed entries added up; the running one counts once it ends. */
	readonly total_seconds: number;
	/** Newest first, at most 200. */
	readonly entries: readonly TimeEntry[];
}

type Row = typeof ownerJobTimeEntries.$inferSelect;
const entryOf = (row: Row): TimeEntry => ({
	id: row.id,
	job_id: row.jobId,
	started_at: row.startedAt,
	ended_at: row.endedAt,
	edited: row.editedAt !== null,
});
const times = (e: { startedAt: Date; endedAt: Date | null }) => ({
	started_at: e.startedAt.toISOString(),
	ended_at: e.endedAt?.toISOString() ?? null,
});

const NO_JOB = refuse("not_found", "There is no such job.");
const NO_ENTRY = refuse(
	"not_found",
	"There is no such time entry on this job.",
);
const AHEAD = refuse("invalid_input", "That time has not come yet.");

const live = isNull(ownerJobTimeEntries.removedAt);
const runningRow = async (db: DbOrTx): Promise<Row | undefined> =>
	(
		await db
			.select()
			.from(ownerJobTimeEntries)
			.where(
				and(
					eq(ownerJobTimeEntries.worker, WORKER),
					isNull(ownerJobTimeEntries.endedAt),
					live,
				),
			)
			.limit(1)
	)[0];

async function jobExists(db: DbOrTx, job_id: string): Promise<boolean> {
	if (!isUuid(job_id)) return false;
	const [job] = await db
		.select({ id: jobs.id })
		.from(jobs)
		.where(eq(jobs.id, job_id))
		.limit(1);
	return job !== undefined;
}

/** The job's time as shown. Undefined: no such job. */
export async function jobTime(
	deps: ServiceDeps,
	job_id: string,
): Promise<JobTime | undefined> {
	if (!(await jobExists(deps.db, job_id))) return undefined;
	const rows = await deps.db
		.select()
		.from(ownerJobTimeEntries)
		.where(and(eq(ownerJobTimeEntries.jobId, job_id), live))
		.orderBy(desc(ownerJobTimeEntries.startedAt), desc(ownerJobTimeEntries.id));
	const entries = rows.map(entryOf);
	const running = await runningRow(deps.db);
	return {
		job_id,
		worker: WORKER,
		now: deps.clock.now(),
		running:
			running !== undefined && running.jobId === job_id
				? entryOf(running)
				: null,
		running_elsewhere:
			running !== undefined && running.jobId !== job_id
				? { job_id: running.jobId }
				: null,
		// Every entry counts, also those past the 200 shown.
		total_seconds: secondsWorked(entries),
		entries: entries.slice(0, 200),
	};
}

/** Starts the clock on a job. `at` is the phone's own time for a clock in it sends later. */
export async function clockIn(
	deps: ServiceDeps,
	input: { readonly job_id: string; readonly at?: Date | undefined },
): Promise<OwnerResult<TimeEntry>> {
	const now = deps.clock.now();
	const at = input.at ?? now;
	if (at.getTime() > now.getTime() + AHEAD_MS) return AHEAD;
	if (at.getTime() < now.getTime() - CLOCK_IN_BACK_MS)
		return refuse(
			"invalid_input",
			"That is more than seven days ago. Clock in now, then correct the entry's times.",
		);
	return inTransaction(deps, async (tx, txDeps) => {
		if (!(await jobExists(tx, input.job_id))) return NO_JOB;
		const row = {
			id: deps.ids.uuid(),
			jobId: input.job_id,
			worker: WORKER,
			startedAt: at,
			endedAt: null,
			editedAt: null,
			removedAt: null,
			createdAt: now,
			updatedAt: now,
		};
		// The one-running index decides: two clock ins at once leave one entry.
		const made = await tx
			.insert(ownerJobTimeEntries)
			.values(row)
			.onConflictDoNothing()
			.returning({ id: ownerJobTimeEntries.id });
		if (made.length === 0) {
			const running = await runningRow(tx);
			return refuse(
				"invalid_transition",
				running !== undefined && running.jobId !== input.job_id
					? "The clock is running on another job. Clock out there first."
					: "The clock is already running on this job.",
			);
		}
		await auditOwner(
			tx,
			txDeps,
			"job_time.clock_in",
			"job_time_entry",
			row.id,
			{
				job_id: input.job_id,
				after: times(row),
			},
		);
		return done(entryOf(row));
	});
}

/** Stops the clock that runs on this job. */
export async function clockOut(
	deps: ServiceDeps,
	input: { readonly job_id: string; readonly at?: Date | undefined },
): Promise<OwnerResult<TimeEntry>> {
	const now = deps.clock.now();
	const at = input.at ?? now;
	if (at.getTime() > now.getTime() + AHEAD_MS) return AHEAD;
	return inTransaction(deps, async (tx, txDeps) => {
		if (!(await jobExists(tx, input.job_id))) return NO_JOB;
		const [running] = await tx
			.select()
			.from(ownerJobTimeEntries)
			.where(
				and(
					eq(ownerJobTimeEntries.jobId, input.job_id),
					eq(ownerJobTimeEntries.worker, WORKER),
					isNull(ownerJobTimeEntries.endedAt),
					live,
				),
			)
			.limit(1)
			.for("update");
		if (running === undefined)
			return refuse(
				"invalid_transition",
				"The clock is not running on this job.",
			);
		if (at.getTime() < running.startedAt.getTime())
			return refuse(
				"invalid_input",
				"That is before the clock was started on this job.",
			);
		const closed = { ...running, endedAt: at, updatedAt: now };
		await tx
			.update(ownerJobTimeEntries)
			.set({ endedAt: at, updatedAt: now })
			.where(eq(ownerJobTimeEntries.id, running.id));
		await auditOwner(
			tx,
			txDeps,
			"job_time.clock_out",
			"job_time_entry",
			running.id,
			{ job_id: input.job_id, before: times(running), after: times(closed) },
		);
		return done(entryOf(closed));
	});
}

/**
 * The owner corrects one entry's times. A closed entry gets a start and an end; a running one a
 * start only (its end is set by clocking out). The trail keeps what stood before.
 */
export async function editTimeEntry(
	deps: ServiceDeps,
	input: {
		readonly job_id: string;
		readonly entry_id: string;
		readonly started_at: Date;
		readonly ended_at: Date | null;
	},
): Promise<OwnerResult<TimeEntry>> {
	if (!isUuid(input.job_id) || !isUuid(input.entry_id)) return NO_ENTRY;
	const now = deps.clock.now();
	const latest = Math.max(
		input.started_at.getTime(),
		input.ended_at?.getTime() ?? 0,
	);
	if (latest > now.getTime() + AHEAD_MS) return AHEAD;
	if (
		input.ended_at !== null &&
		input.ended_at.getTime() < input.started_at.getTime()
	)
		return refuse("invalid_input", "The end is before the start.");
	return inTransaction(deps, async (tx, txDeps) => {
		const [row] = await tx
			.select()
			.from(ownerJobTimeEntries)
			.where(
				and(
					eq(ownerJobTimeEntries.id, input.entry_id),
					eq(ownerJobTimeEntries.jobId, input.job_id),
					live,
				),
			)
			.limit(1)
			.for("update");
		if (row === undefined) return NO_ENTRY;
		if (row.endedAt === null && input.ended_at !== null)
			return refuse(
				"invalid_input",
				"Its clock is still running. Clock out first, then correct the end.",
			);
		if (row.endedAt !== null && input.ended_at === null)
			return refuse("invalid_input", "Give the end too.");
		const next = {
			...row,
			startedAt: input.started_at,
			endedAt: input.ended_at,
			editedAt: now,
			updatedAt: now,
		};
		await tx
			.update(ownerJobTimeEntries)
			.set({
				startedAt: next.startedAt,
				endedAt: next.endedAt,
				editedAt: now,
				updatedAt: now,
			})
			.where(eq(ownerJobTimeEntries.id, row.id));
		await auditOwner(tx, txDeps, "job_time.edit", "job_time_entry", row.id, {
			job_id: input.job_id,
			before: times(row),
			after: times(next),
		});
		return done(entryOf(next));
	});
}

/** Takes one entry out of the job's time (a running one too: its clock stops counting). */
export async function removeTimeEntry(
	deps: ServiceDeps,
	input: { readonly job_id: string; readonly entry_id: string },
): Promise<OwnerResult<{ entry_id: string; job_id: string }>> {
	if (!isUuid(input.job_id) || !isUuid(input.entry_id)) return NO_ENTRY;
	const now = deps.clock.now();
	return inTransaction(deps, async (tx, txDeps) => {
		const [row] = await tx
			.update(ownerJobTimeEntries)
			.set({ removedAt: now, updatedAt: now })
			.where(
				and(
					eq(ownerJobTimeEntries.id, input.entry_id),
					eq(ownerJobTimeEntries.jobId, input.job_id),
					live,
				),
			)
			.returning();
		if (row === undefined) return NO_ENTRY;
		await auditOwner(tx, txDeps, "job_time.remove", "job_time_entry", row.id, {
			job_id: input.job_id,
			before: times(row),
		});
		return done({ entry_id: row.id, job_id: input.job_id });
	});
}

/** One entry in view, by its id (the office's correction page). Undefined: none, or removed. */
export async function getTimeEntry(
	deps: ServiceDeps,
	entry_id: string,
): Promise<TimeEntry | undefined> {
	if (!isUuid(entry_id)) return undefined;
	const [row] = await deps.db
		.select()
		.from(ownerJobTimeEntries)
		.where(and(eq(ownerJobTimeEntries.id, entry_id), live))
		.limit(1);
	return row === undefined ? undefined : entryOf(row);
}
