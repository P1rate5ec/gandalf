import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { ownerAgentTasks } from "../../db/schema.js";
import {
	LIVE_RUN_STATES,
	type OwnerRunState,
	type OwnerTaskSource,
} from "../../domain/owner_agent/vocabulary.js";
import { recordAudit } from "../audit.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";
import { recordEvent } from "./agent_events.js";
import { scrubText } from "./agent_redact.js";

/*
 * The durable record of the owner agent's tasks: every request, model turn, tool call and
 * result. Text is scrubbed of card numbers and token shapes before it is stored. Audit rows
 * hold ids and codes only.
 */

const MAX_REQUEST = 8000;
const MAX_ANSWER = 20_000;
/** A runner silent this long is gone: another may take its task over. */
export const RUNNER_SILENT_MS = 60_000;

export type OwnerTaskRow = {
	id: string;
	conversation_id: string;
	source: string;
	request: string;
	state: string;
	turn_count: number;
	input_tokens: number;
	output_tokens: number;
	final_text: string | null;
	error_code: string | null;
	created_at: Date;
	finished_at: Date | null;
	stop_requested_at: Date | null;
};

const taskColumns = {
	id: ownerAgentTasks.id,
	conversation_id: ownerAgentTasks.conversationId,
	source: ownerAgentTasks.source,
	request: ownerAgentTasks.request,
	state: ownerAgentTasks.state,
	turn_count: ownerAgentTasks.turnCount,
	input_tokens: ownerAgentTasks.inputTokens,
	output_tokens: ownerAgentTasks.outputTokens,
	final_text: ownerAgentTasks.finalText,
	error_code: ownerAgentTasks.errorCode,
	created_at: ownerAgentTasks.createdAt,
	finished_at: ownerAgentTasks.finishedAt,
	stop_requested_at: ownerAgentTasks.stopRequestedAt,
};

/** Said when there is no answer to say. */
const FINISHED: Readonly<Partial<Record<OwnerRunState, string>>> = {
	done: "Done.",
	failed: "I could not finish that task.",
	stopped: "Stopped.",
	over_budget: "I stopped because the task reached its budget.",
};

const isLive = inArray(ownerAgentTasks.state, [...LIVE_RUN_STATES]);

export async function createTask(
	deps: ServiceDeps,
	input: {
		request: string;
		source: OwnerTaskSource;
		runner_id: string;
		conversation_id?: string;
	},
): Promise<string> {
	const now = deps.clock.now();
	const id = deps.ids.uuid();
	await deps.db.insert(ownerAgentTasks).values({
		id,
		conversationId: input.conversation_id ?? id,
		source: input.source,
		request: scrubText(input.request).slice(0, MAX_REQUEST),
		state: "running",
		runnerId: input.runner_id,
		heartbeatAt: now,
		createdAt: now,
	});
	await recordAudit(deps.db, {
		actor_type: "owner",
		action: "owner_agent_task_created",
		entity_type: "owner_agent_task",
		entity_id: id,
		data: { source: input.source },
		at: now,
	});
	await recordEvent(deps.db, deps, {
		task_id: id,
		kind: "task_started",
		speak: "On it.",
	});
	return id;
}

export async function getTask(
	deps: ServiceDeps,
	id: string,
): Promise<OwnerTaskRow | undefined> {
	if (!isUuid(id)) return undefined;
	const [row] = await deps.db
		.select(taskColumns)
		.from(ownerAgentTasks)
		.where(eq(ownerAgentTasks.id, id));
	return row;
}

export function listTasks(
	deps: ServiceDeps,
	limit: number,
): Promise<OwnerTaskRow[]> {
	return deps.db
		.select(taskColumns)
		.from(ownerAgentTasks)
		.orderBy(desc(ownerAgentTasks.createdAt), desc(ownerAgentTasks.id))
		.limit(Math.min(Math.max(1, Math.floor(limit)), 200));
}

/** The finished tasks of a chat before this one, oldest first: what was asked and answered. */
export async function conversationSoFar(
	deps: ServiceDeps,
	conversation_id: string,
	limit: number,
): Promise<{ request: string; answer: string }[]> {
	const rows = await deps.db
		.select(taskColumns)
		.from(ownerAgentTasks)
		.where(
			and(
				eq(ownerAgentTasks.conversationId, conversation_id),
				eq(ownerAgentTasks.state, "done"),
			),
		)
		.orderBy(desc(ownerAgentTasks.createdAt))
		.limit(limit);
	return rows
		.reverse()
		.map((row) => ({ request: row.request, answer: row.final_text ?? "" }));
}

/**
 * The sign of life of a task this runner holds. `lost`: another runner has it, or it is no
 * longer live; `stop`: the owner pressed stop.
 */
export async function heartbeat(
	deps: ServiceDeps,
	task_id: string,
	runner_id: string,
): Promise<"ok" | "stop" | "lost"> {
	const [row] = await deps.db
		.update(ownerAgentTasks)
		.set({ heartbeatAt: deps.clock.now() })
		.where(
			and(
				eq(ownerAgentTasks.id, task_id),
				eq(ownerAgentTasks.runnerId, runner_id),
				isLive,
			),
		)
		.returning({ stop: ownerAgentTasks.stopRequestedAt });
	if (row === undefined) return "lost";
	return row.stop === null ? "ok" : "stop";
}

/** Adds one model turn's use and returns the totals the task's budget is checked against. */
export async function addTaskUse(
	deps: ServiceDeps,
	task_id: string,
	used: { input_tokens: number; output_tokens: number },
): Promise<{ turns: number; tokens: number }> {
	const [row] = await deps.db
		.update(ownerAgentTasks)
		.set({
			turnCount: sql`${ownerAgentTasks.turnCount} + 1`,
			inputTokens: sql`${ownerAgentTasks.inputTokens} + ${used.input_tokens}`,
			outputTokens: sql`${ownerAgentTasks.outputTokens} + ${used.output_tokens}`,
		})
		.where(eq(ownerAgentTasks.id, task_id))
		.returning({
			turns: ownerAgentTasks.turnCount,
			input: ownerAgentTasks.inputTokens,
			output: ownerAgentTasks.outputTokens,
		});
	return {
		turns: row?.turns ?? 0,
		tokens: (row?.input ?? 0) + (row?.output ?? 0),
	};
}

/** Moves a live task to a state; a finished task never changes again. */
export async function setTaskState(
	deps: ServiceDeps,
	task_id: string,
	state: OwnerRunState,
	end: { final_text?: string; error_code?: string } = {},
): Promise<boolean> {
	const now = deps.clock.now();
	const finished = !LIVE_RUN_STATES.includes(state);
	return inTransaction(deps, async (tx) => {
		const rows = await tx
			.update(ownerAgentTasks)
			.set({
				state,
				heartbeatAt: now,
				...(finished ? { finishedAt: now } : {}),
				...(end.final_text === undefined
					? {}
					: { finalText: scrubText(end.final_text).slice(0, MAX_ANSWER) }),
				...(end.error_code === undefined
					? {}
					: { errorCode: end.error_code.slice(0, 64) }),
			})
			.where(and(eq(ownerAgentTasks.id, task_id), isLive))
			.returning({ id: ownerAgentTasks.id });
		if (rows.length === 0) return false;
		if (finished) {
			await recordEvent(tx, deps, {
				task_id,
				kind: "task_finished",
				// The answer itself, so that a voice client can say it.
				speak:
					state === "done" && end.final_text !== undefined
						? end.final_text
						: (FINISHED[state] ?? "The task ended."),
			});
			await recordAudit(tx, {
				actor_type: "owner",
				action: "owner_agent_task_finished",
				entity_type: "owner_agent_task",
				entity_id: task_id,
				data: { state, error_code: end.error_code?.slice(0, 64) ?? null },
				at: now,
			});
		}
		return true;
	});
}

/** The stop button. False when the task is not live. */
export async function requestStop(
	deps: ServiceDeps,
	task_id: string,
): Promise<boolean> {
	if (!isUuid(task_id)) return false;
	const rows = await deps.db
		.update(ownerAgentTasks)
		.set({ stopRequestedAt: deps.clock.now() })
		.where(and(eq(ownerAgentTasks.id, task_id), isLive))
		.returning({ id: ownerAgentTasks.id });
	return rows.length > 0;
}

/**
 * Asks every live task to stop (the phone's stop-everything, review m4). Each task's runner sees
 * the request at its next heartbeat; the caller aborts its own at once. Returns which runner
 * held each one.
 */
export async function requestStopAll(
	deps: ServiceDeps,
): Promise<{ id: string; runner_id: string }[]> {
	return deps.db
		.update(ownerAgentTasks)
		.set({ stopRequestedAt: deps.clock.now() })
		.where(isLive)
		.returning({ id: ownerAgentTasks.id, runner_id: ownerAgentTasks.runnerId });
}

/** Live tasks this runner may take over: theirs is silent. Taken one by one, atomically. */
export async function adoptSilentTasks(
	deps: ServiceDeps,
	runner_id: string,
): Promise<string[]> {
	const now = deps.clock.now();
	const rows = await deps.db
		.update(ownerAgentTasks)
		.set({ runnerId: runner_id, heartbeatAt: now })
		.where(
			and(
				isLive,
				lt(
					ownerAgentTasks.heartbeatAt,
					new Date(now.getTime() - RUNNER_SILENT_MS),
				),
			),
		)
		.returning({ id: ownerAgentTasks.id });
	return rows.map((row) => row.id);
}

/** A clean shutdown lets the next start take the tasks over at once. */
export async function releaseTasks(
	deps: ServiceDeps,
	runner_id: string,
): Promise<void> {
	await deps.db
		.update(ownerAgentTasks)
		.set({ heartbeatAt: new Date(0) })
		.where(and(eq(ownerAgentTasks.runnerId, runner_id), isLive));
}
