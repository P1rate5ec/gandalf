import { containsCardNumber } from "../lib/format";
import { ApiError } from "./client";
import { CHECKLIST_ITEMS_MAX, CHECKLIST_LABEL_MAX, type ChecklistItem, type JobChecklist, type JobTime, type TimeEntry } from "./jobsched";

// Practice mode for contract section "jobsched" (lane jobsched, D-185, D-186): a job's checklist and
// the time worked on it, as the computer keeps them (src/services/office/job_checklists.ts and
// job_time.ts), with fictional jobs only. Only the owner is clocked; one clock runs at a time.

function refuse(status: number, code: string, message: string): never {
	throw new ApiError("server", code, message, status);
}

type Item = ChecklistItem & { removed: boolean };
type Entry = { id: string; job_id: string; started_at: string; ended_at: string | null; edited: boolean; removed: boolean };

const AHEAD_MS = 2 * 60 * 1000;
const seconds = (e: { started_at: string; ended_at: string | null }) =>
	e.ended_at === null ? null : Math.max(0, Math.floor((Date.parse(e.ended_at) - Date.parse(e.started_at)) / 1000));
const shape = (e: Entry): TimeEntry => ({ id: e.id, started_at: e.started_at, ended_at: e.ended_at, seconds: seconds(e), edited: e.edited });
const same = (l: string) => l.trim().toLowerCase();

export class MockJobsched {
	private readonly items = new Map<string, Item[]>();
	private readonly templates = new Map<string, string[]>();
	private readonly entries: Entry[] = [];
	private seq = 0;

	constructor(
		private readonly now: () => Date,
		private readonly typeOf: (jobId: string) => string | null | undefined,
	) {}

	private id(prefix: string) {
		this.seq += 1;
		return `${prefix}_${String(this.seq).padStart(4, "0")}`;
	}

	private job(jobId: string): string | null {
		const type = this.typeOf(jobId);
		if (type === undefined) refuse(404, "not_found", "There is no such job.");
		return type;
	}

	private live(jobId: string): Item[] {
		return (this.items.get(jobId) ?? []).filter((i) => !i.removed);
	}

	private notAhead(at: string) {
		const t = Date.parse(at);
		if (Number.isNaN(t)) refuse(400, "bad_request", "Send the time (UTC).");
		if (t > this.now().getTime() + AHEAD_MS) refuse(422, "refused", "That time has not come yet.");
		return t;
	}

	checklist(jobId: string): JobChecklist {
		const type = this.job(jobId);
		const saved = type === null ? undefined : this.templates.get(type);
		return {
			job_id: jobId,
			job_type: type,
			template: saved && saved.length > 0 ? { lines: saved.length } : null,
			items: this.live(jobId).map(({ removed: _r, ...i }, position) => ({ ...i, position })),
		};
	}

	add(jobId: string, label: string) {
		this.job(jobId);
		const words = label.trim();
		if (words.length === 0) refuse(422, "refused", "A line needs some words.");
		if (words.length > CHECKLIST_LABEL_MAX) refuse(422, "refused", `A line is at most ${CHECKLIST_LABEL_MAX} characters.`);
		// biome-ignore lint/suspicious/noControlCharactersInRegex: the point is to find them
		if (containsCardNumber(words) || /[\u0000-\u001f\u007f]/.test(words))
			refuse(422, "refused", "A line is one line of words. A card number is never kept. Change the words.");
		const live = this.live(jobId);
		if (live.length >= CHECKLIST_ITEMS_MAX) refuse(422, "refused", `A job's checklist holds at most ${CHECKLIST_ITEMS_MAX} lines.`);
		const at = this.now().toISOString();
		const item: Item = { id: this.id("cl"), label: words, done: false, done_at: null, position: live.length, removed: false };
		this.items.set(jobId, [...(this.items.get(jobId) ?? []), item]);
		return { item_id: item.id, job_id: jobId, at };
	}

	private item(jobId: string, itemId: string): Item {
		const item = this.live(jobId).find((i) => i.id === itemId);
		if (!item) refuse(404, "not_found", "There is no such line on this job.");
		return item;
	}

	tick(jobId: string, itemId: string, done: boolean, at: string) {
		this.notAhead(at);
		const item = this.item(jobId, itemId);
		item.done = done;
		item.done_at = done ? new Date(Date.parse(at)).toISOString() : null;
		return { item_id: itemId, job_id: jobId, done, done_at: item.done_at };
	}

	reorder(jobId: string, itemIds: string[]) {
		this.job(jobId);
		const live = this.live(jobId);
		const wanted = new Set(itemIds);
		if (wanted.size !== itemIds.length || wanted.size !== live.length || live.some((i) => !wanted.has(i.id)))
			refuse(409, "conflict", "The checklist changed since you saw it. Look again, then put it in order.");
		const removed = (this.items.get(jobId) ?? []).filter((i) => i.removed);
		this.items.set(jobId, [...itemIds.map((id) => live.find((i) => i.id === id) as Item), ...removed]);
		return { job_id: jobId, count: live.length };
	}

	remove(jobId: string, itemId: string) {
		this.item(jobId, itemId).removed = true;
		return { item_id: itemId, job_id: jobId, removed: true as const };
	}

	saveTemplate(jobId: string) {
		const type = this.job(jobId);
		if (type === null) refuse(422, "refused", "This job has no job type, so there is no template for it.");
		const labels = this.live(jobId).map((i) => i.label);
		this.templates.set(type, labels);
		return { job_type: type, lines: labels.length };
	}

	applyTemplate(jobId: string) {
		const type = this.job(jobId);
		if (type === null) refuse(422, "refused", "This job has no job type, so there is no template for it.");
		const saved = this.templates.get(type) ?? [];
		if (saved.length === 0) refuse(404, "not_found", "No checklist is saved for this job type yet.");
		const have = new Set(this.live(jobId).map((i) => same(i.label)));
		let added = 0;
		for (const label of saved) {
			if (have.has(same(label))) continue;
			have.add(same(label));
			this.add(jobId, label);
			added += 1;
		}
		return { job_id: jobId, added };
	}

	private running(): Entry | undefined {
		return this.entries.find((e) => !e.removed && e.ended_at === null);
	}

	time(jobId: string): JobTime {
		this.job(jobId);
		const mine = this.entries.filter((e) => e.job_id === jobId && !e.removed).sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));
		const run = this.running();
		return {
			job_id: jobId,
			worker: "owner",
			now: this.now().toISOString(),
			running: run && run.job_id === jobId ? { entry_id: run.id, started_at: run.started_at } : null,
			running_elsewhere: run && run.job_id !== jobId ? { job_id: run.job_id } : null,
			total_seconds: mine.reduce((sum, e) => sum + (seconds(e) ?? 0), 0),
			entries: mine.slice(0, 200).map(shape),
		};
	}

	clockIn(jobId: string, at: string) {
		this.job(jobId);
		this.notAhead(at);
		const run = this.running();
		if (run)
			refuse(
				409,
				"conflict",
				run.job_id === jobId ? "The clock is already running on this job." : "The clock is running on another job. Clock out there first.",
			);
		const e: Entry = { id: this.id("te"), job_id: jobId, started_at: new Date(Date.parse(at)).toISOString(), ended_at: null, edited: false, removed: false };
		this.entries.push(e);
		return { entry_id: e.id, job_id: jobId, started_at: e.started_at };
	}

	clockOut(jobId: string, at: string) {
		this.job(jobId);
		const t = this.notAhead(at);
		const run = this.running();
		if (!run || run.job_id !== jobId) refuse(409, "conflict", "The clock is not running on this job.");
		if (t < Date.parse(run.started_at)) refuse(422, "refused", "That is before the clock was started on this job.");
		run.ended_at = new Date(t).toISOString();
		return { entry_id: run.id, job_id: jobId, started_at: run.started_at, ended_at: run.ended_at, seconds: seconds(run) };
	}

	edit(jobId: string, entryId: string, startedAt: string, endedAt: string | null) {
		const start = this.notAhead(startedAt);
		const end = endedAt === null ? null : this.notAhead(endedAt);
		if (end !== null && end < start) refuse(422, "refused", "The end is before the start.");
		const e = this.entries.find((x) => x.id === entryId && x.job_id === jobId && !x.removed);
		if (!e) refuse(404, "not_found", "There is no such time entry on this job.");
		if (e.ended_at === null && end !== null) refuse(422, "refused", "Its clock is still running. Clock out first, then correct the end.");
		if (e.ended_at !== null && end === null) refuse(422, "refused", "Give the end too.");
		e.started_at = new Date(start).toISOString();
		e.ended_at = end === null ? null : new Date(end).toISOString();
		e.edited = true;
		return shape(e);
	}

	removeEntry(jobId: string, entryId: string) {
		const e = this.entries.find((x) => x.id === entryId && x.job_id === jobId && !x.removed);
		if (!e) refuse(404, "not_found", "There is no such time entry on this job.");
		e.removed = true;
		return { entry_id: entryId, job_id: jobId, removed: true as const };
	}
}
