import { createHash } from "node:crypto";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { ownerRoutineRuns, ownerRoutines } from "../../db/schema.js";
import { redactSecrets } from "../../domain/owner_agent/redact_secrets.js";
import { nextRunAfter } from "../../domain/recurring/next_run.js";
import { MAX_INSTRUCTION, parseRoutine } from "../../domain/recurring/parse.js";
import {
	confirmQuestion,
	instructionWords,
	readBack,
} from "../../domain/recurring/read_back.js";
import {
	canonical,
	checkSchedule,
	type RoutineSchedule,
} from "../../domain/recurring/schedule.js";
import {
	LIVE_RUN_STATES,
	type RoutineState,
	type RoutineVia,
	type RunState,
	type RunTrigger,
} from "../../domain/recurring/vocabulary.js";
import { redactCardNumbers } from "../../domain/safety/index.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import { recordAudit } from "../audit.js";
import {
	type DbOrTx,
	inTransaction,
	isUuid,
	type ServiceDeps,
	sqlState,
} from "../deps.js";

/*
 * OWNER ONLY. Routines (D-156): proposed from the owner's words or from a structure (the model's
 * or the phone's), always through the one gate (checkSchedule) and the one read-back; stored only
 * when the owner confirms the exact read-back he was shown (its SHA-256), never on a model's or a
 * phone's say-so. Audit rows hold ids and codes, never the owner's words.
 */

export const MAX_ROUTINES = 50;
export const MAX_RESULT = 2000;

export interface Proposal {
	readonly schedule: RoutineSchedule;
	readonly timezone: string;
	readonly instruction: string;
	/** "Every Monday at 8:00 AM Toronto time: check unpaid invoices and tell me." */
	readonly read_back: string;
	/** The read-back and "Save?": what the owner is asked. */
	readonly question: string;
	/** SHA-256 (hex) of `read_back`: the confirmation names these exact words. */
	readonly read_back_sha256: string;
	/** UTC; when it would first run if saved now. */
	readonly first_run_at: Date;
}

export type ProposeError =
	| { code: "not_understood"; reason: string; question: string }
	| { code: "timezone_unknown"; question: string };

export type SaveError =
	| ProposeError
	| { code: "changed"; question: string }
	| { code: "too_many"; question: string };

const sha256 = (text: string): string =>
	createHash("sha256").update(text, "utf8").digest("hex");

const TZ_UNKNOWN: ProposeError = {
	code: "timezone_unknown",
	question:
		"The business's time zone is not set, so I can't tell when a routine is due. Set it in the business file (locale.timezone) first.",
};

/** The owner's words as kept: card numbers and token shapes out, trimmed, bounded. */
function cleanInstruction(text: string): string {
	const carded = redactCardNumbers(text.replaceAll("\u0000", "")).text;
	return instructionWords(redactSecrets(carded).text).replace(/\s+/g, " ");
}

function proposal(
	deps: ServiceDeps,
	schedule: RoutineSchedule,
	instruction: string,
): Result<Proposal, ProposeError> {
	const timezone = deps.config.locale.timezone;
	if (timezone === undefined) return err(TZ_UNKNOWN);
	const words = cleanInstruction(instruction);
	if (words === "" || words.length > MAX_INSTRUCTION)
		return err({
			code: "not_understood",
			reason: "no_instruction",
			question:
				"What should I do each time? Say it in a sentence, like: check unpaid invoices and tell me.",
		});
	const first = nextRunAfter(schedule, timezone, deps.clock.now());
	if (first === undefined) return err(TZ_UNKNOWN);
	const said = readBack(schedule, timezone, words);
	return ok({
		schedule: canonical(schedule),
		timezone,
		instruction: words,
		read_back: said,
		question: confirmQuestion(said),
		read_back_sha256: sha256(said),
		first_run_at: first,
	});
}

/** From the owner's sentence: "every Monday at 8, check unpaid invoices and tell me". */
export function proposeFromWords(
	deps: ServiceDeps,
	sentence: string,
): Result<Proposal, ProposeError> {
	const parsed = parseRoutine(sentence);
	if (!parsed.ok)
		return err({
			code: "not_understood",
			reason: parsed.error.code,
			question: parsed.error.question,
		});
	return proposal(deps, parsed.value.schedule, parsed.value.instruction);
}

/** From a structure someone else proposed (the model, the phone): the gate decides, not they. */
export function proposeFromParts(
	deps: ServiceDeps,
	input: { schedule: unknown; instruction: string },
): Result<Proposal, ProposeError> {
	const checked = checkSchedule(input.schedule);
	if (!checked.ok)
		return err({
			code: "not_understood",
			reason: checked.error.code,
			question: checked.error.question,
		});
	return proposal(deps, checked.value, input.instruction);
}

const CHANGED = {
	code: "changed" as const,
	question:
		"That is not the routine you were shown (it, or the business's time zone, changed). Look at it again and confirm.",
};

/**
 * Stores a routine the owner confirmed. The read-back is computed again here from the structure
 * and must hash to what the owner was shown; anything else is refused.
 */
export async function saveRoutine(
	deps: ServiceDeps,
	input: {
		schedule: unknown;
		instruction: string;
		read_back_sha256: string;
		via: RoutineVia;
	},
): Promise<Result<{ routine: RoutineView }, SaveError>> {
	const made = proposeFromParts(deps, input);
	if (!made.ok) return made;
	const p = made.value;
	if (p.read_back_sha256 !== input.read_back_sha256.toLowerCase())
		return err(CHANGED);
	return inTransaction(deps, async (tx, txDeps) => {
		const [count] = await tx
			.select({ n: sql<number>`count(*)::int` })
			.from(ownerRoutines)
			.where(ne(ownerRoutines.state, "deleted"));
		if ((count?.n ?? 0) >= MAX_ROUTINES)
			return err({
				code: "too_many" as const,
				question: `You have ${MAX_ROUTINES} routines already. Delete one you don't need first.`,
			});
		const now = deps.clock.now();
		const id = txDeps.ids.uuid();
		await tx.insert(ownerRoutines).values({
			id,
			instruction: p.instruction,
			schedule: p.schedule,
			timezone: p.timezone,
			readBack: p.read_back,
			state: "active",
			nextRunAt: p.first_run_at,
			createdVia: input.via,
			createdAt: now,
			updatedAt: now,
		});
		await audit(tx, deps, "owner_routine_created", id, {
			via: input.via,
			kind: p.schedule.kind,
		});
		const routine = await viewOf(tx, id);
		if (routine === undefined)
			throw new Error("routine: not found after insert");
		return ok({ routine });
	});
}

const audit = (
	db: DbOrTx,
	deps: ServiceDeps,
	action: string,
	id: string,
	data: Record<string, unknown> = {},
) =>
	recordAudit(db, {
		actor_type: "owner",
		action,
		entity_type: "owner_routine",
		entity_id: id,
		data,
		at: deps.clock.now(),
	});

// --- reading ------------------------------------------------------------------------------

export interface RunView {
	readonly id: string;
	readonly routine_id: string;
	readonly trigger: RunTrigger;
	readonly state: RunState;
	readonly due_at: Date;
	readonly missed: number;
	readonly task_id: string | null;
	readonly result: string | null;
	readonly created_at: Date;
	readonly started_at: Date | null;
	readonly finished_at: Date | null;
}

export interface RoutineView {
	readonly id: string;
	readonly instruction: string;
	readonly schedule: RoutineSchedule;
	readonly timezone: string;
	readonly read_back: string;
	readonly state: Exclude<RoutineState, "deleted">;
	readonly next_run_at: Date | null;
	readonly last_run_at: Date | null;
	readonly created_via: RoutineVia;
	readonly created_at: Date;
	readonly updated_at: Date;
	/** The latest run, live or ended. */
	readonly last_run: RunView | null;
}

const runColumns = {
	id: ownerRoutineRuns.id,
	routine_id: ownerRoutineRuns.routineId,
	trigger: ownerRoutineRuns.trigger,
	state: ownerRoutineRuns.state,
	due_at: ownerRoutineRuns.dueAt,
	missed: ownerRoutineRuns.missed,
	task_id: ownerRoutineRuns.taskId,
	result: ownerRoutineRuns.result,
	created_at: ownerRoutineRuns.createdAt,
	started_at: ownerRoutineRuns.startedAt,
	finished_at: ownerRoutineRuns.finishedAt,
};

type RunRow = Omit<RunView, "trigger" | "state"> & {
	trigger: string;
	state: string;
};
const asRun = (row: RunRow): RunView => ({
	...row,
	trigger: row.trigger as RunTrigger,
	state: row.state as RunState,
});

async function latestRuns(
	db: DbOrTx,
	ids: readonly string[],
): Promise<Map<string, RunView>> {
	if (ids.length === 0) return new Map();
	const rows = await db
		.selectDistinctOn([ownerRoutineRuns.routineId], runColumns)
		.from(ownerRoutineRuns)
		.where(inArray(ownerRoutineRuns.routineId, [...ids]))
		.orderBy(
			ownerRoutineRuns.routineId,
			desc(ownerRoutineRuns.createdAt),
			desc(ownerRoutineRuns.id),
		);
	return new Map(rows.map((row) => [row.routine_id, asRun(row)]));
}

type RoutineRow = typeof ownerRoutines.$inferSelect;
const asView = (row: RoutineRow, last: RunView | undefined): RoutineView => ({
	id: row.id,
	instruction: row.instruction,
	schedule: row.schedule,
	timezone: row.timezone,
	read_back: row.readBack,
	state: row.state as Exclude<RoutineState, "deleted">,
	next_run_at: row.nextRunAt,
	last_run_at: row.lastRunAt,
	created_via: row.createdVia as RoutineVia,
	created_at: row.createdAt,
	updated_at: row.updatedAt,
	last_run: last ?? null,
});

async function viewOf(
	db: DbOrTx,
	id: string,
): Promise<RoutineView | undefined> {
	const [row] = await db
		.select()
		.from(ownerRoutines)
		.where(and(eq(ownerRoutines.id, id), ne(ownerRoutines.state, "deleted")));
	if (row === undefined) return undefined;
	return asView(row, (await latestRuns(db, [id])).get(id));
}

/** Every routine that is not deleted: active ones by next run, then paused ones. */
export async function listRoutines(deps: ServiceDeps): Promise<RoutineView[]> {
	const rows = await deps.db
		.select()
		.from(ownerRoutines)
		.where(ne(ownerRoutines.state, "deleted"))
		.orderBy(
			sql`${ownerRoutines.nextRunAt} asc nulls last`,
			desc(ownerRoutines.createdAt),
		)
		.limit(MAX_ROUTINES);
	const last = await latestRuns(
		deps.db,
		rows.map((r) => r.id),
	);
	return rows.map((row) => asView(row, last.get(row.id)));
}

export async function getRoutine(
	deps: ServiceDeps,
	id: string,
): Promise<RoutineView | undefined> {
	return isUuid(id) ? viewOf(deps.db, id) : undefined;
}

/** The runs of one routine, newest first. */
export async function routineHistory(
	deps: ServiceDeps,
	id: string,
	limit = 30,
): Promise<RunView[] | undefined> {
	if ((await getRoutine(deps, id)) === undefined) return undefined;
	const rows = await deps.db
		.select(runColumns)
		.from(ownerRoutineRuns)
		.where(eq(ownerRoutineRuns.routineId, id))
		.orderBy(desc(ownerRoutineRuns.createdAt), desc(ownerRoutineRuns.id))
		.limit(Math.min(Math.max(1, Math.floor(limit)), 100));
	return rows.map(asRun);
}

// --- changing -----------------------------------------------------------------------------

export type ChangeError = {
	code: "not_found" | "already" | "running" | "timezone_unknown";
	message: string;
};

const NOT_FOUND: ChangeError = {
	code: "not_found",
	message: "There is no such routine.",
};

async function locked(tx: DbOrTx, id: string): Promise<RoutineRow | undefined> {
	if (!isUuid(id)) return undefined;
	const [row] = await tx
		.select()
		.from(ownerRoutines)
		.where(and(eq(ownerRoutines.id, id), ne(ownerRoutines.state, "deleted")))
		.for("update");
	return row;
}

/** A run that has not started is called off with the routine; one already started goes on. */
async function cancelWaiting(
	tx: DbOrTx,
	deps: ServiceDeps,
	id: string,
	why: string,
): Promise<void> {
	await tx
		.update(ownerRoutineRuns)
		.set({ state: "cancelled", result: why, finishedAt: deps.clock.now() })
		.where(
			and(
				eq(ownerRoutineRuns.routineId, id),
				eq(ownerRoutineRuns.state, "due"),
			),
		);
}

export function pauseRoutine(
	deps: ServiceDeps,
	id: string,
): Promise<Result<{ routine: RoutineView }, ChangeError>> {
	return inTransaction(deps, async (tx) => {
		const row = await locked(tx, id);
		if (row === undefined) return err(NOT_FOUND);
		if (row.state === "paused")
			return err({
				code: "already" as const,
				message: "It is already paused.",
			});
		await tx
			.update(ownerRoutines)
			.set({ state: "paused", nextRunAt: null, updatedAt: deps.clock.now() })
			.where(eq(ownerRoutines.id, id));
		await cancelWaiting(tx, deps, id, "Paused before it ran.");
		await audit(tx, deps, "owner_routine_paused", id);
		return ok({ routine: (await viewOf(tx, id)) as RoutineView });
	});
}

/** Back on: the next run is the next one from now; what was missed while paused does not run. */
export function resumeRoutine(
	deps: ServiceDeps,
	id: string,
): Promise<Result<{ routine: RoutineView }, ChangeError>> {
	return inTransaction(deps, async (tx) => {
		const row = await locked(tx, id);
		if (row === undefined) return err(NOT_FOUND);
		if (row.state === "active")
			return err({ code: "already" as const, message: "It is already on." });
		const next = nextRunAfter(row.schedule, row.timezone, deps.clock.now());
		if (next === undefined)
			return err({
				code: "timezone_unknown" as const,
				message: "Its time zone can't be read, so it can't be turned back on.",
			});
		await tx
			.update(ownerRoutines)
			.set({ state: "active", nextRunAt: next, updatedAt: deps.clock.now() })
			.where(eq(ownerRoutines.id, id));
		await audit(tx, deps, "owner_routine_resumed", id);
		return ok({ routine: (await viewOf(tx, id)) as RoutineView });
	});
}

/** Gone from every list; its runs stay as history (a started one finishes). */
export function deleteRoutine(
	deps: ServiceDeps,
	id: string,
): Promise<Result<{ deleted: true }, ChangeError>> {
	return inTransaction(deps, async (tx) => {
		const row = await locked(tx, id);
		if (row === undefined) return err(NOT_FOUND);
		const now = deps.clock.now();
		await tx
			.update(ownerRoutines)
			.set({
				state: "deleted",
				nextRunAt: null,
				deletedAt: now,
				updatedAt: now,
			})
			.where(eq(ownerRoutines.id, id));
		await cancelWaiting(tx, deps, id, "Deleted before it ran.");
		await audit(tx, deps, "owner_routine_deleted", id);
		return ok({ deleted: true as const });
	});
}

/**
 * Asks for one run now, outside the schedule (the next scheduled run does not move). Refused while
 * a run of it is waiting or under way. A paused routine may be run now: the owner asked for it.
 */
export async function runRoutineNow(
	deps: ServiceDeps,
	id: string,
): Promise<Result<{ run: RunView }, ChangeError>> {
	try {
		return await inTransaction(deps, async (tx, txDeps) => {
			const row = await locked(tx, id);
			if (row === undefined) return err(NOT_FOUND);
			const live = await tx
				.select({ id: ownerRoutineRuns.id })
				.from(ownerRoutineRuns)
				.where(
					and(
						eq(ownerRoutineRuns.routineId, id),
						inArray(ownerRoutineRuns.state, [...LIVE_RUN_STATES]),
					),
				);
			if (live.length > 0) return err(RUNNING);
			const now = deps.clock.now();
			const run_id = txDeps.ids.uuid();
			await tx.insert(ownerRoutineRuns).values({
				id: run_id,
				routineId: id,
				dueAt: now,
				trigger: "run_now",
				state: "due",
				createdAt: now,
			});
			await audit(tx, deps, "owner_routine_run_asked", id, { run_id });
			const [run] = await tx
				.select(runColumns)
				.from(ownerRoutineRuns)
				.where(eq(ownerRoutineRuns.id, run_id));
			return ok({ run: asRun(run as RunRow) });
		});
	} catch (error) {
		// Two asks at once: the one-live-run index refuses the second.
		if (sqlState(error) === "23505") return err(RUNNING);
		throw error;
	}
}

const RUNNING: ChangeError = {
	code: "running",
	message: "It is already running, or waiting to run. Wait for it to finish.",
};

/** How long past due before the pages say something is not running. */
export const ATTENTION_AFTER_MS = 10 * 60_000;

export type Attention = "clock_not_running" | "assistant_not_running";

/**
 * What the owner should know when a routine is not moving: its time passed and the clock did not
 * mark it (the clock is off), or its run waits and the owner server did not start it (the
 * assistant is off, or has no model). Null when all is well.
 */
export function routineAttention(r: RoutineView, now: Date): Attention | null {
	const late = (at: Date) => now.getTime() - at.getTime() > ATTENTION_AFTER_MS;
	if (r.last_run?.state === "due" && late(r.last_run.created_at))
		return "assistant_not_running";
	if (r.state === "active" && r.next_run_at !== null && late(r.next_run_at))
		return "clock_not_running";
	return null;
}

export const ATTENTION_WORDS: Readonly<Record<Attention, string>> = {
	clock_not_running:
		"Its time has passed and it hasn't run: the clock (pnpm clock) is not running on the computer.",
	assistant_not_running:
		"It is waiting to run: the assistant (pnpm owner:server, with a model) is not running on the computer.",
};
