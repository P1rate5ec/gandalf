import { and, asc, eq, isNull } from "drizzle-orm";
import {
	jobs,
	ownerJobChecklistItems,
	ownerJobChecklistTemplates,
} from "../../db/schema.js";
import {
	AHEAD_MS,
	CHECKLIST_ITEMS_MAX,
	CHECKLIST_LABEL_MAX,
	cleanChecklistLabel,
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
 * A job's checklist (lane jobsched, D-185): the lines the owner wants done on one job, in his
 * order, each ticked when it is done. The owner's own record, from his phone or the office pages;
 * never shown to a customer and never read by the receptionist. A line is one line of his words;
 * a card number is refused, never stored. Nothing is deleted: a removed line keeps its row, out of
 * view. The words are blanked when the job's contact is erased (retention_office.ts).
 *
 * A template is the lines the owner saved from a job for that job's type (its `service_id`, a key
 * of his service list). Nothing is made up: a type he saved nothing for has no template, and a
 * template is put on a job only when he asks.
 */

export interface ChecklistItem {
	readonly id: string;
	readonly label: string;
	readonly done_at: Date | null;
	/** Its place in the list, from 0. */
	readonly position: number;
}

export interface JobChecklist {
	readonly job_id: string;
	/** The job's type (`jobs.service_id`); null when the job has none. */
	readonly job_type: string | null;
	/** The lines saved for that type; null when there are none. */
	readonly template: { readonly labels: readonly string[] } | null;
	readonly items: readonly ChecklistItem[];
}

const NO_JOB = refuse("not_found", "There is no such job.");
const NO_LINE = refuse("not_found", "There is no such line on this job.");

const liveItems = (db: DbOrTx, job_id: string) =>
	db
		.select()
		.from(ownerJobChecklistItems)
		.where(
			and(
				eq(ownerJobChecklistItems.jobId, job_id),
				isNull(ownerJobChecklistItems.removedAt),
			),
		)
		.orderBy(
			asc(ownerJobChecklistItems.position),
			asc(ownerJobChecklistItems.createdAt),
			asc(ownerJobChecklistItems.id),
		);

/** The job, locked until the transaction ends, so two changes to one list never interleave. */
async function lockJob(tx: DbOrTx, job_id: string) {
	if (!isUuid(job_id)) return undefined;
	const [job] = await tx
		.select({ id: jobs.id, serviceId: jobs.serviceId })
		.from(jobs)
		.where(eq(jobs.id, job_id))
		.limit(1)
		.for("update");
	return job;
}

const labelsOf = (stored: unknown): string[] =>
	Array.isArray(stored)
		? stored.filter((l): l is string => typeof l === "string")
		: [];

async function templateOf(
	db: DbOrTx,
	service_id: string | null,
): Promise<string[] | null> {
	if (service_id === null) return null;
	const [row] = await db
		.select()
		.from(ownerJobChecklistTemplates)
		.where(eq(ownerJobChecklistTemplates.serviceId, service_id))
		.limit(1);
	const labels = row === undefined ? [] : labelsOf(row.labels);
	return labels.length === 0 ? null : labels;
}

/** The job's checklist as shown. Undefined: no such job. */
export async function jobChecklist(
	deps: ServiceDeps,
	job_id: string,
): Promise<JobChecklist | undefined> {
	if (!isUuid(job_id)) return undefined;
	const [job] = await deps.db
		.select({ id: jobs.id, serviceId: jobs.serviceId })
		.from(jobs)
		.where(eq(jobs.id, job_id))
		.limit(1);
	if (job === undefined) return undefined;
	const labels = await templateOf(deps.db, job.serviceId);
	return {
		job_id: job.id,
		job_type: job.serviceId,
		template: labels === null ? null : { labels },
		items: (await liveItems(deps.db, job.id)).map((row, position) => ({
			id: row.id,
			label: row.label,
			done_at: row.doneAt,
			position,
		})),
	};
}

const LABEL_WORDS = {
	empty: "A line needs some words.",
	too_long: `A line is at most ${CHECKLIST_LABEL_MAX} characters.`,
	bad_words:
		"A line is one line of words. A card number is never kept. Change the words.",
} as const;
const FULL = `A job's checklist holds at most ${CHECKLIST_ITEMS_MAX} lines.`;

export async function addChecklistItem(
	deps: ServiceDeps,
	input: { readonly job_id: string; readonly label: string },
): Promise<OwnerResult<{ item_id: string; job_id: string; created_at: Date }>> {
	const clean = cleanChecklistLabel(input.label);
	if (!clean.ok) return refuse("invalid_input", LABEL_WORDS[clean.code]);
	return inTransaction(deps, async (tx, txDeps) => {
		const job = await lockJob(tx, input.job_id);
		if (job === undefined) return NO_JOB;
		const live = await liveItems(tx, job.id);
		if (live.length >= CHECKLIST_ITEMS_MAX)
			return refuse("invalid_input", FULL);
		const now = deps.clock.now();
		const id = deps.ids.uuid();
		await tx.insert(ownerJobChecklistItems).values({
			id,
			jobId: job.id,
			label: clean.label,
			position: (live.at(-1)?.position ?? -1) + 1,
			createdAt: now,
			updatedAt: now,
		});
		await auditOwner(
			tx,
			txDeps,
			"job_checklist.add",
			"job_checklist_item",
			id,
			{
				job_id: job.id,
			},
		);
		return done({ item_id: id, job_id: job.id, created_at: now });
	});
}

/** Ticks or unticks one line. `at` is the phone's own time for a tick it sends later. */
export async function setChecklistItemDone(
	deps: ServiceDeps,
	input: {
		readonly job_id: string;
		readonly item_id: string;
		readonly done: boolean;
		readonly at?: Date | undefined;
	},
): Promise<
	OwnerResult<{ item_id: string; job_id: string; done_at: Date | null }>
> {
	if (!isUuid(input.job_id) || !isUuid(input.item_id)) return NO_LINE;
	const now = deps.clock.now();
	if (input.at !== undefined && input.at.getTime() > now.getTime() + AHEAD_MS)
		return refuse("invalid_input", "That time has not come yet.");
	const done_at = input.done ? (input.at ?? now) : null;
	return inTransaction(deps, async (tx, txDeps) => {
		const changed = await tx
			.update(ownerJobChecklistItems)
			.set({ doneAt: done_at, updatedAt: now })
			.where(
				and(
					eq(ownerJobChecklistItems.id, input.item_id),
					eq(ownerJobChecklistItems.jobId, input.job_id),
					isNull(ownerJobChecklistItems.removedAt),
				),
			)
			.returning({ id: ownerJobChecklistItems.id });
		if (changed.length === 0) return NO_LINE;
		await auditOwner(
			tx,
			txDeps,
			input.done ? "job_checklist.tick" : "job_checklist.untick",
			"job_checklist_item",
			input.item_id,
			{ job_id: input.job_id },
		);
		return done({ item_id: input.item_id, job_id: input.job_id, done_at });
	});
}

/** Puts the lines in the order given: exactly the lines in view, each once, or nothing changes. */
export async function reorderChecklist(
	deps: ServiceDeps,
	input: { readonly job_id: string; readonly item_ids: readonly string[] },
): Promise<OwnerResult<{ job_id: string; count: number }>> {
	return inTransaction(deps, async (tx, txDeps) => {
		const job = await lockJob(tx, input.job_id);
		if (job === undefined) return NO_JOB;
		const live = await liveItems(tx, job.id);
		const wanted = new Set(input.item_ids);
		if (
			wanted.size !== input.item_ids.length ||
			wanted.size !== live.length ||
			live.some((row) => !wanted.has(row.id))
		)
			return refuse(
				"invalid_transition",
				"The checklist changed since you saw it. Look again, then put it in order.",
			);
		const now = deps.clock.now();
		for (const [position, id] of input.item_ids.entries())
			await tx
				.update(ownerJobChecklistItems)
				.set({ position, updatedAt: now })
				.where(eq(ownerJobChecklistItems.id, id));
		await auditOwner(tx, txDeps, "job_checklist.reorder", "job", job.id, {
			count: live.length,
		});
		return done({ job_id: job.id, count: live.length });
	});
}

/** Moves one line one place up or down (the office page's buttons). At the end: nothing changes. */
export async function moveChecklistItem(
	deps: ServiceDeps,
	input: {
		readonly job_id: string;
		readonly item_id: string;
		readonly direction: "up" | "down";
	},
): Promise<OwnerResult<{ job_id: string; count: number }>> {
	const view = await jobChecklist(deps, input.job_id);
	if (view === undefined) return NO_JOB;
	const ids = view.items.map((i) => i.id);
	const at = ids.indexOf(input.item_id);
	if (at === -1) return NO_LINE;
	const to = input.direction === "up" ? at - 1 : at + 1;
	if (to < 0 || to >= ids.length)
		return done({ job_id: view.job_id, count: ids.length });
	[ids[at], ids[to]] = [ids[to] as string, ids[at] as string];
	return reorderChecklist(deps, { job_id: view.job_id, item_ids: ids });
}

export async function removeChecklistItem(
	deps: ServiceDeps,
	input: { readonly job_id: string; readonly item_id: string },
): Promise<OwnerResult<{ item_id: string; job_id: string }>> {
	if (!isUuid(input.job_id) || !isUuid(input.item_id)) return NO_LINE;
	const now = deps.clock.now();
	return inTransaction(deps, async (tx, txDeps) => {
		const changed = await tx
			.update(ownerJobChecklistItems)
			.set({ removedAt: now, updatedAt: now })
			.where(
				and(
					eq(ownerJobChecklistItems.id, input.item_id),
					eq(ownerJobChecklistItems.jobId, input.job_id),
					isNull(ownerJobChecklistItems.removedAt),
				),
			)
			.returning({ id: ownerJobChecklistItems.id });
		if (changed.length === 0) return NO_LINE;
		await auditOwner(
			tx,
			txDeps,
			"job_checklist.remove",
			"job_checklist_item",
			input.item_id,
			{ job_id: input.job_id },
		);
		return done({ item_id: input.item_id, job_id: input.job_id });
	});
}

const NO_TYPE = refuse(
	"invalid_input",
	"This job has no job type, so there is no template for it.",
);
const same = (label: string) => label.trim().toLowerCase();

/** Saves the job's lines in view as the template of the job's type, in place of what was saved. */
export async function saveChecklistTemplate(
	deps: ServiceDeps,
	input: { readonly job_id: string },
): Promise<OwnerResult<{ job_type: string; lines: number }>> {
	return inTransaction(deps, async (tx, txDeps) => {
		const job = await lockJob(tx, input.job_id);
		if (job === undefined) return NO_JOB;
		if (job.serviceId === null) return NO_TYPE;
		const labels = (await liveItems(tx, job.id)).map((row) => row.label);
		const now = deps.clock.now();
		await tx
			.insert(ownerJobChecklistTemplates)
			.values({ serviceId: job.serviceId, labels, updatedAt: now })
			.onConflictDoUpdate({
				target: ownerJobChecklistTemplates.serviceId,
				set: { labels, updatedAt: now },
			});
		await auditOwner(tx, txDeps, "job_checklist.template_save", "job", job.id, {
			job_type: job.serviceId,
			lines: labels.length,
		});
		return done({ job_type: job.serviceId, lines: labels.length });
	});
}

/** Adds the template's lines the job does not have yet, after its own. Done twice, adds nothing. */
export async function applyChecklistTemplate(
	deps: ServiceDeps,
	input: { readonly job_id: string },
): Promise<OwnerResult<{ job_id: string; added: number }>> {
	return inTransaction(deps, async (tx, txDeps) => {
		const job = await lockJob(tx, input.job_id);
		if (job === undefined) return NO_JOB;
		if (job.serviceId === null) return NO_TYPE;
		const labels = await templateOf(tx, job.serviceId);
		if (labels === null)
			return refuse(
				"not_found",
				"No checklist is saved for this job type yet.",
			);
		const live = await liveItems(tx, job.id);
		const have = new Set(live.map((row) => same(row.label)));
		const missing: string[] = [];
		for (const label of labels) {
			// A stored line is checked again: only what a line may be is put on a job.
			const clean = cleanChecklistLabel(label);
			if (!clean.ok || have.has(same(clean.label))) continue;
			have.add(same(clean.label));
			missing.push(clean.label);
		}
		if (live.length + missing.length > CHECKLIST_ITEMS_MAX)
			return refuse("invalid_input", FULL);
		const now = deps.clock.now();
		let position = (live.at(-1)?.position ?? -1) + 1;
		if (missing.length > 0)
			await tx.insert(ownerJobChecklistItems).values(
				missing.map((label) => ({
					id: deps.ids.uuid(),
					jobId: job.id,
					label,
					position: position++,
					createdAt: now,
					updatedAt: now,
				})),
			);
		await auditOwner(
			tx,
			txDeps,
			"job_checklist.template_apply",
			"job",
			job.id,
			{
				job_type: job.serviceId,
				added: missing.length,
			},
		);
		return done({ job_id: job.id, added: missing.length });
	});
}
