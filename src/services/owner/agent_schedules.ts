import { and, asc, eq, lte } from "drizzle-orm";
import {
	ownerAgentScheduleFires,
	ownerAgentSchedules,
} from "../../db/schema.js";
import type { ScheduleKind } from "../../domain/owner_agent/day_vocabulary.js";
import { nextDue, type Repeat } from "../../domain/owner_agent/schedule.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import { recordAudit } from "../audit.js";
import {
	type DbOrTx,
	inTransaction,
	isUuid,
	type ServiceDeps,
} from "../deps.js";
import { recordEvent } from "./agent_events.js";
import { scrubText } from "./agent_redact.js";
import { createTask } from "./agent_tasks.js";

/*
 * OWNER ONLY. Reminders and standing tasks. A firing, its event or its task, and the next due
 * time are one transaction, and the firing has a primary key: a crash loses nothing and a
 * restart fires nothing twice. A time missed while the server was off fires once, late.
 */

export const MAX_ACTIVE_SCHEDULES = 100;
const MAX_TEXT = 1000;

export type ScheduleRow = typeof ownerAgentSchedules.$inferSelect;
export type ScheduleError = {
	code: "timezone_unknown" | "in_the_past" | "never_due" | "too_many" | "empty";
};

async function add(
	deps: ServiceDeps,
	input: {
		kind: ScheduleKind;
		text: string;
		next_at: Date;
		repeat: Repeat | null;
		timezone: string;
		task_id?: string;
	},
): Promise<Result<{ schedule_id: string; next_at: Date }, ScheduleError>> {
	const text = scrubText(input.text).trim().slice(0, MAX_TEXT);
	if (text === "") return err({ code: "empty" });
	return inTransaction(deps, async (tx, txDeps) => {
		const active = await tx
			.select({ id: ownerAgentSchedules.id })
			.from(ownerAgentSchedules)
			.where(eq(ownerAgentSchedules.state, "active"))
			.limit(MAX_ACTIVE_SCHEDULES);
		if (active.length >= MAX_ACTIVE_SCHEDULES)
			return err({ code: "too_many" as const });
		const schedule_id = txDeps.ids.uuid();
		await tx.insert(ownerAgentSchedules).values({
			id: schedule_id,
			kind: input.kind,
			text,
			timezone: input.timezone,
			repeat:
				input.repeat === null
					? null
					: { days: [...input.repeat.days], time: input.repeat.time },
			nextAt: input.next_at,
			createdByTaskId: input.task_id ?? null,
			createdAt: deps.clock.now(),
		});
		await audit(tx, deps, "owner_schedule_created", schedule_id, {
			kind: input.kind,
		});
		return ok({ schedule_id, next_at: input.next_at });
	});
}

const audit = (
	db: DbOrTx,
	deps: ServiceDeps,
	action: string,
	id: string,
	data: Record<string, unknown>,
) =>
	recordAudit(db, {
		actor_type: "owner",
		action,
		entity_type: "owner_agent_schedule",
		entity_id: id,
		data,
		at: deps.clock.now(),
	});

export async function addReminder(
	deps: ServiceDeps,
	input: { text: string; at: Date; task_id?: string },
): Promise<Result<{ schedule_id: string; next_at: Date }, ScheduleError>> {
	if (input.at.getTime() <= deps.clock.now().getTime())
		return err({ code: "in_the_past" });
	return add(deps, {
		kind: "reminder",
		text: input.text,
		next_at: input.at,
		repeat: null,
		timezone: deps.config.locale.timezone ?? "UTC",
		...(input.task_id === undefined ? {} : { task_id: input.task_id }),
	});
}

export async function addStandingTask(
	deps: ServiceDeps,
	input: { text: string; repeat: Repeat; task_id?: string },
): Promise<Result<{ schedule_id: string; next_at: Date }, ScheduleError>> {
	const { timezone } = deps.config.locale;
	if (timezone === undefined) return err({ code: "timezone_unknown" });
	const next_at = nextDue(input.repeat, timezone, deps.clock.now());
	if (next_at === undefined) return err({ code: "never_due" });
	return add(deps, {
		kind: "standing",
		text: input.text,
		next_at,
		repeat: input.repeat,
		timezone,
		...(input.task_id === undefined ? {} : { task_id: input.task_id }),
	});
}

export function listSchedules(deps: ServiceDeps): Promise<ScheduleRow[]> {
	return deps.db
		.select()
		.from(ownerAgentSchedules)
		.where(eq(ownerAgentSchedules.state, "active"))
		.orderBy(asc(ownerAgentSchedules.nextAt))
		.limit(MAX_ACTIVE_SCHEDULES);
}

export async function cancelSchedule(
	deps: ServiceDeps,
	schedule_id: string,
): Promise<Result<{ schedule_id: string }, { code: "not_found" }>> {
	if (!isUuid(schedule_id)) return err({ code: "not_found" });
	const rows = await deps.db
		.update(ownerAgentSchedules)
		.set({ state: "cancelled", nextAt: null, endedAt: deps.clock.now() })
		.where(
			and(
				eq(ownerAgentSchedules.id, schedule_id),
				eq(ownerAgentSchedules.state, "active"),
			),
		)
		.returning({ id: ownerAgentSchedules.id });
	if (rows.length === 0) return err({ code: "not_found" });
	await audit(deps.db, deps, "owner_schedule_cancelled", schedule_id, {});
	return ok({ schedule_id });
}

/** The ids due now, oldest first. */
export async function dueSchedules(deps: ServiceDeps): Promise<string[]> {
	const rows = await deps.db
		.select({ id: ownerAgentSchedules.id })
		.from(ownerAgentSchedules)
		.where(
			and(
				eq(ownerAgentSchedules.state, "active"),
				lte(ownerAgentSchedules.nextAt, deps.clock.now()),
			),
		)
		.orderBy(asc(ownerAgentSchedules.nextAt))
		.limit(20);
	return rows.map((row) => row.id);
}

export type Fired =
	| { readonly kind: "reminder" }
	| { readonly kind: "standing"; readonly task_id: string };

/**
 * Fires one schedule if it is due. A standing task is stored as a normal task of `runner_id`
 * in the same transaction; with no runner (no model) it is left due.
 */
export function fireSchedule(
	deps: ServiceDeps,
	schedule_id: string,
	runner_id: string | undefined,
): Promise<Fired | undefined> {
	return inTransaction(deps, async (tx, txDeps) => {
		const now = deps.clock.now();
		const [row] = await tx
			.select()
			.from(ownerAgentSchedules)
			.where(eq(ownerAgentSchedules.id, schedule_id))
			.for("update");
		if (
			row === undefined ||
			row.state !== "active" ||
			row.nextAt === null ||
			row.nextAt.getTime() > now.getTime()
		)
			return undefined;
		if (row.kind === "standing" && runner_id === undefined) return undefined;
		const fired = await tx
			.insert(ownerAgentScheduleFires)
			.values({
				scheduleKey: row.id,
				dueKey: row.nextAt.toISOString(),
				firedAt: now,
			})
			.onConflictDoNothing()
			.returning({ key: ownerAgentScheduleFires.scheduleKey });
		const next =
			row.repeat === null ? undefined : nextDue(row.repeat, row.timezone, now);
		let task_id: string | undefined;
		if (fired.length > 0 && row.kind === "standing" && runner_id !== undefined)
			task_id = await createTask(txDeps, {
				request: row.text,
				source: "schedule",
				runner_id,
			});
		if (fired.length > 0 && row.kind === "reminder") {
			const late = Math.floor((now.getTime() - row.nextAt.getTime()) / 60_000);
			await recordEvent(tx, deps, {
				kind: "reminder",
				ref_id: row.id,
				speak: `Reminder${late >= 5 ? `, ${late} minutes late` : ""}: ${row.text}`,
			});
		}
		await tx
			.update(ownerAgentSchedules)
			.set({
				lastFiredAt: now,
				...(task_id === undefined ? {} : { lastTaskId: task_id }),
				...(next === undefined
					? { state: "done", nextAt: null, endedAt: now }
					: { nextAt: next }),
			})
			.where(eq(ownerAgentSchedules.id, row.id));
		if (fired.length === 0) return undefined;
		await audit(tx, deps, "owner_schedule_fired", row.id, { kind: row.kind });
		return task_id === undefined
			? { kind: "reminder" as const }
			: { kind: "standing" as const, task_id };
	});
}

/** Once per business day for a briefing: true for the one caller that gets to say it. */
export async function claimDay(
	db: DbOrTx,
	deps: ServiceDeps,
	key: "briefing" | "debrief",
	day: string,
): Promise<boolean> {
	const rows = await db
		.insert(ownerAgentScheduleFires)
		.values({ scheduleKey: key, dueKey: day, firedAt: deps.clock.now() })
		.onConflictDoNothing()
		.returning({ key: ownerAgentScheduleFires.scheduleKey });
	return rows.length > 0;
}
