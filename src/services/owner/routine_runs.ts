import { and, asc, eq, inArray } from "drizzle-orm";
import {
	ownerAgentTasks,
	ownerRoutineRuns,
	ownerRoutines,
} from "../../db/schema.js";
import { timeWords, zoneWords } from "../../domain/recurring/read_back.js";
import { zonedAt } from "../../domain/scheduling/zone.js";
import { recordAudit } from "../audit.js";
import { inTransaction, type ServiceDeps } from "../deps.js";
import { MAX_RESULT } from "../recurring/routines.js";
import { recordEvent } from "./agent_events.js";
import { scrubText } from "./agent_redact.js";
import { createTask } from "./agent_tasks.js";

/*
 * OWNER ONLY. The owner server's part of routines (D-156): a run the clock (or "run now") marked
 * due becomes a normal owner-agent task of source "recurring", and when that task ends its words
 * become the run's result and an item in the owner's event stream. The task runs under every gate
 * of the owner agent (src/domain/owner_agent/effects.ts): reading and drafting run; sending,
 * spending, changing a booking or a rule waits for the owner's approval of the exact bytes. So a
 * routine that would message a customer or move money leaves a draft that waits; it never sends.
 */

/** The part of the owner runner this needs. */
export interface RoutineRunner {
	readonly id: string;
	hasRoom(): boolean;
	adopt(task_id: string): void;
}

const START_LIMIT = 10;

/** The words of the task: the owner's own instruction, with what code knows about the run. */
export function taskRequest(input: {
	read_back: string;
	instruction: string;
	timezone: string;
	due_at: Date;
	now: Date;
	missed: number;
	trigger: "schedule" | "run_now";
}): string {
	const lines = [
		input.trigger === "run_now"
			? `The owner asked to run this routine now: ${input.read_back}`
			: `This routine is due: ${input.read_back}`,
	];
	const late = input.now.getTime() - input.due_at.getTime();
	if (input.trigger === "schedule" && late >= 15 * 60_000) {
		const due = zonedAt(input.due_at, input.timezone);
		const hm = `${String(due.hour).padStart(2, "0")}:${String(due.minute).padStart(2, "0")}`;
		lines.push(
			`It was due ${due.toPlainDate().toString()} at ${timeWords(hm)} ${zoneWords(input.timezone)} and runs late, because nothing was running then.`,
		);
	}
	if (input.missed > 0)
		lines.push(
			`${input.missed} earlier ${input.missed === 1 ? "run was" : "runs were"} missed while nothing was running; they are not repeated. Run it once, for now.`,
		);
	lines.push(
		"Do it now and end with what you found, in a few plain sentences for the owner. Anything that would message a customer or move money is a draft for the owner's approval; never send it yourself.",
	);
	lines.push(`The routine: ${input.instruction}`);
	return lines.join("\n");
}

/** Starts the due runs while the runner has room; the rest wait for the next tick. */
export async function startDueRuns(
	deps: ServiceDeps,
	runner: RoutineRunner,
): Promise<number> {
	const due = await deps.db
		.select({ id: ownerRoutineRuns.id })
		.from(ownerRoutineRuns)
		.where(eq(ownerRoutineRuns.state, "due"))
		.orderBy(asc(ownerRoutineRuns.createdAt), asc(ownerRoutineRuns.id))
		.limit(START_LIMIT);
	let started = 0;
	for (const { id } of due) {
		if (!runner.hasRoom()) break;
		const task_id = await startOne(deps, id, runner.id);
		if (task_id !== undefined) {
			runner.adopt(task_id);
			started++;
		}
	}
	return started;
}

async function startOne(
	deps: ServiceDeps,
	run_id: string,
	runner_id: string,
): Promise<string | undefined> {
	return inTransaction(deps, async (tx, txDeps) => {
		const now = deps.clock.now();
		const [run] = await tx
			.select()
			.from(ownerRoutineRuns)
			.where(eq(ownerRoutineRuns.id, run_id))
			.for("update", { skipLocked: true });
		if (run === undefined || run.state !== "due") return undefined;
		const [routine] = await tx
			.select()
			.from(ownerRoutines)
			.where(eq(ownerRoutines.id, run.routineId));
		const runs =
			routine !== undefined &&
			(routine.state === "active" ||
				(routine.state === "paused" && run.trigger === "run_now"));
		if (routine === undefined || !runs) {
			await tx
				.update(ownerRoutineRuns)
				.set({
					state: "cancelled",
					result: "The routine was paused or deleted before it ran.",
					finishedAt: now,
				})
				.where(eq(ownerRoutineRuns.id, run_id));
			return undefined;
		}
		const task_id = await createTask(txDeps, {
			request: taskRequest({
				read_back: routine.readBack,
				instruction: routine.instruction,
				timezone: routine.timezone,
				due_at: run.dueAt,
				now,
				missed: run.missed,
				trigger: run.trigger as "schedule" | "run_now",
			}),
			source: "recurring",
			runner_id,
		});
		await tx
			.update(ownerRoutineRuns)
			.set({ state: "running", taskId: task_id, startedAt: now })
			.where(eq(ownerRoutineRuns.id, run_id));
		await tx
			.update(ownerRoutines)
			.set({ lastRunAt: now })
			.where(eq(ownerRoutines.id, routine.id));
		await recordAudit(tx, {
			actor_type: "system",
			action: "owner_routine_run_started",
			entity_type: "owner_routine",
			entity_id: routine.id,
			data: { run_id, task_id, trigger: run.trigger, missed: run.missed },
			at: now,
		});
		return task_id;
	});
}

const ENDED: Readonly<Record<string, "done" | "failed" | "stopped">> = {
	done: "done",
	failed: "failed",
	over_budget: "failed",
	stopped: "stopped",
};

const ENDED_WORDS: Readonly<Record<"done" | "failed" | "stopped", string>> = {
	done: "Done.",
	failed: "It could not finish.",
	stopped: "It was stopped.",
};

/** Follows the started runs: waiting for approval while their task does, ended when it ends. */
export async function collectRuns(deps: ServiceDeps): Promise<number> {
	const rows = await deps.db
		.select({
			run_id: ownerRoutineRuns.id,
			run_state: ownerRoutineRuns.state,
			routine_id: ownerRoutineRuns.routineId,
			task_state: ownerAgentTasks.state,
			final_text: ownerAgentTasks.finalText,
			instruction: ownerRoutines.instruction,
		})
		.from(ownerRoutineRuns)
		.innerJoin(ownerAgentTasks, eq(ownerAgentTasks.id, ownerRoutineRuns.taskId))
		.innerJoin(ownerRoutines, eq(ownerRoutines.id, ownerRoutineRuns.routineId))
		.where(inArray(ownerRoutineRuns.state, ["running", "waiting_approval"]))
		.limit(50);
	let ended = 0;
	for (const row of rows) {
		const end = ENDED[row.task_state];
		if (end === undefined) {
			const waiting =
				row.task_state === "waiting_approval" ||
				row.task_state === "waiting_owner";
			const state = waiting ? "waiting_approval" : "running";
			if (state !== row.run_state)
				await deps.db
					.update(ownerRoutineRuns)
					.set({ state })
					.where(
						and(
							eq(ownerRoutineRuns.id, row.run_id),
							eq(ownerRoutineRuns.state, row.run_state),
						),
					);
			continue;
		}
		const result =
			end === "done" && row.final_text !== null && row.final_text.trim() !== ""
				? scrubText(row.final_text).trim().slice(0, MAX_RESULT)
				: ENDED_WORDS[end];
		const changed = await inTransaction(deps, async (tx) => {
			const now = deps.clock.now();
			const done = await tx
				.update(ownerRoutineRuns)
				.set({ state: end, result, finishedAt: now })
				.where(
					and(
						eq(ownerRoutineRuns.id, row.run_id),
						inArray(ownerRoutineRuns.state, ["running", "waiting_approval"]),
					),
				)
				.returning({ id: ownerRoutineRuns.id });
			if (done.length === 0) return false;
			await recordEvent(tx, deps, {
				kind: "routine_result",
				ref_id: row.routine_id,
				speak: resultWords(end, row.instruction),
			});
			return true;
		});
		if (changed) ended++;
	}
	return ended;
}

/** The item in the owner's stream; the answer itself is the task's own last event. */
export function resultWords(
	end: "done" | "failed" | "stopped",
	instruction: string,
): string {
	if (end === "done") return `Your routine ran: ${instruction}.`;
	if (end === "stopped") return `Your routine was stopped: ${instruction}.`;
	return `Your routine could not finish: ${instruction}. Look at it in Routines.`;
}

/** One tick of the owner server: start what is due, then follow what runs. */
export async function routineTick(
	deps: ServiceDeps,
	runner: RoutineRunner | undefined,
): Promise<{ started: number; ended: number }> {
	const ended = await collectRuns(deps);
	const started = runner === undefined ? 0 : await startDueRuns(deps, runner);
	return { started, ended };
}
