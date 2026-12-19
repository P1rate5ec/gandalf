// Contract section "jobsched" (lane jobsched, D-185, D-186): a job's checklist and the time worked on
// it. The owner's own records; never shown to a customer. Every time is UTC (ISO 8601 with Z) on the
// wire; the phone shows it in the business's zone. The answer to a change holds ids, counts and
// times only, never a line's words. Four changes take a replay key and may wait in the field queue:
// a line added, a tick, clock in, clock out. The rest are done while connected.

import type { Replay } from "./field";

export type ChecklistItem = { id: string; label: string; done: boolean; done_at: string | null; position: number };

/** `GET /jobs/:id/checklist`. `template` counts the lines saved for the job's type, if any. */
export type JobChecklist = {
	job_id: string;
	/** The job's type (a key of the owner's service list); null when the job has none. */
	job_type: string | null;
	template: { lines: number } | null;
	items: ChecklistItem[];
};

export type TimeEntry = { id: string; started_at: string; ended_at: string | null; seconds: number | null; edited: boolean };

/** `GET /jobs/:id/time`. Only the owner is clocked: there is no crew record (FL-392). */
export type JobTime = {
	job_id: string;
	worker: "owner";
	/** The computer's time when it answered. */
	now: string;
	running: { entry_id: string; started_at: string } | null;
	/** The clock runs on another job. */
	running_elsewhere: { job_id: string } | null;
	/** The closed entries added up; the running one is not in it. */
	total_seconds: number;
	/** Newest first, at most 200. */
	entries: TimeEntry[];
};

export type ChecklistAdded = { item_id: string; job_id: string; at: string };
export type ChecklistTicked = { item_id: string; job_id: string; done: boolean; done_at: string | null };
export type ClockedIn = { entry_id: string; job_id: string; started_at: string };
export type ClockedOut = { entry_id: string; job_id: string; started_at: string; ended_at: string | null; seconds: number | null };

/** The longest checklist line the computer keeps, and the most lines on one job. */
export const CHECKLIST_LABEL_MAX = 200;
export const CHECKLIST_ITEMS_MAX = 100;

export interface JobschedApi {
	jobChecklist(jobId: string): Promise<JobChecklist>;
	addChecklistItem(jobId: string, label: string, opts?: Replay): Promise<ChecklistAdded>;
	/** `at`: when the owner ticked it, sent with the tick so a queued one keeps its time. */
	tickChecklistItem(jobId: string, itemId: string, done: boolean, at: string, opts?: Replay): Promise<ChecklistTicked>;
	reorderChecklist(jobId: string, itemIds: string[]): Promise<{ job_id: string; count: number }>;
	removeChecklistItem(jobId: string, itemId: string): Promise<{ item_id: string; job_id: string; removed: true }>;
	saveChecklistTemplate(jobId: string): Promise<{ job_type: string; lines: number }>;
	applyChecklistTemplate(jobId: string): Promise<{ job_id: string; added: number }>;
	jobTime(jobId: string): Promise<JobTime>;
	/** `at`: when the owner tapped (the same bytes live and from the queue, so a replay matches). */
	clockIn(jobId: string, at: string, opts?: Replay): Promise<ClockedIn>;
	clockOut(jobId: string, at: string, opts?: Replay): Promise<ClockedOut>;
	editTimeEntry(jobId: string, entryId: string, startedAt: string, endedAt: string | null): Promise<TimeEntry>;
	removeTimeEntry(jobId: string, entryId: string): Promise<{ entry_id: string; job_id: string; removed: true }>;
}

/** "2 h 05 min", "45 min", "0 min": whole minutes, rounded down. */
export function hoursWords(seconds: number): string {
	const minutes = Math.floor(Math.max(0, seconds) / 60);
	const hours = Math.floor(minutes / 60);
	return hours === 0 ? `${minutes} min` : `${hours} h ${String(minutes % 60).padStart(2, "0")} min`;
}

/** A running clock: "1:02:09" (hours, minutes, seconds). */
export function clockFace(seconds: number): string {
	const s = Math.floor(Math.max(0, seconds));
	const two = (n: number) => String(n).padStart(2, "0");
	return `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}

function wallParts(at: number, timeZone: string) {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone,
		hourCycle: "h23",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
	}).formatToParts(new Date(at));
	const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? Number.NaN);
	return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour") % 24, minute: get("minute") };
}

/** An instant as the wall time the owner types and reads: "2030-01-07 10:05" in the business's zone. */
export function wallMinute(iso: string, timeZone: string): string {
	const p = wallParts(Date.parse(iso), timeZone);
	const two = (n: number) => String(n).padStart(2, "0");
	return `${p.year}-${two(p.month)}-${two(p.day)} ${two(p.hour)}:${two(p.minute)}`;
}

const WALL = /^(\d{4})-(\d{2})-(\d{2})[ T]([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * The UTC instant (ISO) of a wall time typed in the business's zone. Null for anything else, a day
 * that does not exist, or a time the clocks skip. A time the clocks repeat is the earlier one.
 */
export function parseWallMinute(words: string, timeZone: string): string | null {
	const m = WALL.exec(words.trim());
	if (!m) return null;
	const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
	const asUtc = Date.UTC(y, mo - 1, d, h, mi);
	const back = new Date(asUtc);
	if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
	const offsetAt = (at: number) => {
		const p = wallParts(at, timeZone);
		return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(at / 60_000) * 60_000;
	};
	// The offsets either side of the guess (a day apart covers every change of the clocks).
	const candidates = [offsetAt(asUtc - 86_400_000), offsetAt(asUtc + 86_400_000)].map((o) => asUtc - o).sort((a, b) => a - b);
	for (const at of candidates)
		if (wallMinute(new Date(at).toISOString(), timeZone) === `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`) return new Date(at).toISOString();
	return null;
}
