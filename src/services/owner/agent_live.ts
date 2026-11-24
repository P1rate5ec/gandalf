import { and, eq, isNull } from "drizzle-orm";
import { ownerAgentRuns, ownerAgentTasks } from "../../db/schema.js";
import type { DbOrTx } from "../deps.js";

/*
 * Whatever stores an agent's words first locks its task's row and stores nothing once the task
 * has ended. The contact erase ends the task under the same lock before it blanks the record,
 * so an agent still at work cannot write the contact back. Always the task first, then its
 * runs, so the two never wait for each other.
 */

export class TaskEndedError extends Error {
	constructor() {
		super("the task has ended");
		this.name = "TaskEndedError";
	}
}

/** True when the task is live; its row stays locked until the transaction ends. */
export async function lockLiveTask(
	tx: DbOrTx,
	task_id: string,
): Promise<boolean> {
	const rows = await tx
		.select({ id: ownerAgentTasks.id })
		.from(ownerAgentTasks)
		.where(
			and(eq(ownerAgentTasks.id, task_id), isNull(ownerAgentTasks.finishedAt)),
		)
		.for("no key update");
	return rows.length > 0;
}

export async function requireLiveTask(
	tx: DbOrTx,
	task_id: string,
): Promise<void> {
	if (!(await lockLiveTask(tx, task_id))) throw new TaskEndedError();
}

/** The same, for a run's task. */
export async function lockLiveTaskOfRun(
	tx: DbOrTx,
	run_id: string,
): Promise<boolean> {
	const [run] = await tx
		.select({ task_id: ownerAgentRuns.taskId })
		.from(ownerAgentRuns)
		.where(eq(ownerAgentRuns.id, run_id));
	return run !== undefined && lockLiveTask(tx, run.task_id);
}
