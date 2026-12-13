import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import { ownerRoutineRuns, ownerRoutines } from "../../db/schema.js";
import { nextRunAfter, runsBetween } from "../../domain/recurring/next_run.js";
import { LIVE_RUN_STATES } from "../../domain/recurring/vocabulary.js";
import { recordAudit } from "../audit.js";
import { inTransaction, type ServiceDeps } from "../deps.js";

/*
 * The clock's part of routines (D-156): once a pass, every active routine whose next run has come
 * gets one run marked due, and its next run moves to the first one after now. A routine missed
 * many times while nothing ran (the computer was off) is due once, with the count of what it
 * stands for; never once for each. A routine due again while its last run still waits or runs is
 * folded into that run. Each routine is its own transaction: one that fails leaves the others.
 * Needs nothing but the office role's grants: it writes owner_routines and owner_routine_runs.
 */

export const FIRE_LIMIT = 20;

export interface FireReport {
	/** Runs marked due. */
	fired: number;
	/** Due times folded into a run that was already waiting or running. */
	folded: number;
	/** Routines whose zone or schedule could not be read: paused, never guessed. */
	paused: number;
	errors: number;
	/** More were due than one pass takes. */
	more: boolean;
}

type Outcome = "fired" | "folded" | "paused" | "none";

async function fireOne(deps: ServiceDeps, id: string): Promise<Outcome> {
	return inTransaction(deps, async (tx, txDeps) => {
		const now = deps.clock.now();
		const [row] = await tx
			.select()
			.from(ownerRoutines)
			.where(eq(ownerRoutines.id, id))
			.for("update", { skipLocked: true });
		if (
			row === undefined ||
			row.state !== "active" ||
			row.nextRunAt === null ||
			row.nextRunAt.getTime() > now.getTime()
		)
			return "none";
		const due = row.nextRunAt;
		const next = nextRunAfter(row.schedule, row.timezone, now);
		if (next === undefined) {
			await tx
				.update(ownerRoutines)
				.set({ state: "paused", nextRunAt: null, updatedAt: now })
				.where(eq(ownerRoutines.id, id));
			await audit(tx, now, "owner_routine_paused_unreadable", id, {});
			return "paused";
		}
		const times = Math.max(
			1,
			runsBetween(row.schedule, row.timezone, due, now),
		);
		const [live] = await tx
			.select({ id: ownerRoutineRuns.id })
			.from(ownerRoutineRuns)
			.where(
				and(
					eq(ownerRoutineRuns.routineId, id),
					inArray(ownerRoutineRuns.state, [...LIVE_RUN_STATES]),
				),
			)
			.for("update");
		let outcome: Outcome;
		if (live !== undefined) {
			await tx
				.update(ownerRoutineRuns)
				.set({ missed: sql`${ownerRoutineRuns.missed} + ${times}` })
				.where(eq(ownerRoutineRuns.id, live.id));
			outcome = "folded";
		} else {
			const run_id = txDeps.ids.uuid();
			await tx
				.insert(ownerRoutineRuns)
				.values({
					id: run_id,
					routineId: id,
					dueAt: due,
					trigger: "schedule",
					missed: times - 1,
					state: "due",
					createdAt: now,
				})
				.onConflictDoNothing();
			outcome = "fired";
		}
		await tx
			.update(ownerRoutines)
			.set({ nextRunAt: next })
			.where(eq(ownerRoutines.id, id));
		await audit(tx, now, `owner_routine_${outcome}`, id, {
			missed: times - 1,
		});
		return outcome;
	});
}

const audit = (
	tx: Parameters<typeof recordAudit>[0],
	at: Date,
	action: string,
	id: string,
	data: Record<string, unknown>,
) =>
	recordAudit(tx, {
		actor_type: "system",
		action,
		entity_type: "owner_routine",
		entity_id: id,
		data,
		at,
	});

/** One pass: what is due now, oldest first, at most `limit`. */
export async function fireDueRoutines(
	deps: ServiceDeps,
	limit = FIRE_LIMIT,
): Promise<FireReport> {
	const report: FireReport = {
		fired: 0,
		folded: 0,
		paused: 0,
		errors: 0,
		more: false,
	};
	const due = await deps.db
		.select({ id: ownerRoutines.id })
		.from(ownerRoutines)
		.where(
			and(
				eq(ownerRoutines.state, "active"),
				lte(ownerRoutines.nextRunAt, deps.clock.now()),
			),
		)
		.orderBy(asc(ownerRoutines.nextRunAt), asc(ownerRoutines.id))
		.limit(limit + 1);
	report.more = due.length > limit;
	for (const { id } of due.slice(0, limit)) {
		try {
			const outcome = await fireOne(deps, id);
			if (outcome !== "none") report[outcome]++;
		} catch {
			report.errors++;
		}
	}
	return report;
}
