import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
	ownerAgentRuns,
	ownerAgentSessions,
	ownerAgentSteps,
	ownerAgentTasks,
} from "../../db/schema.js";
import {
	LIVE_RUN_STATES,
	type OwnerRunState,
	type OwnerStepKind,
} from "../../domain/owner_agent/vocabulary.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";
import { recordEvent } from "./agent_events.js";
import {
	lockLiveTask,
	lockLiveTaskOfRun,
	requireLiveTask,
	TaskEndedError,
} from "./agent_live.js";
import { scrubText } from "./agent_redact.js";
import {
	confirmedSha256In,
	scrubKeeping,
	scrubStored,
	sha256UnderKeys,
} from "./sha256_fields.js";

/*
 * Agent runs (the orchestrator and the specialists it dispatched), their sessions (working
 * memory, the checkpoint a restart resumes from) and their steps. Scrubbed before storage.
 */

const MAX_TEXT = 20_000;
const MAX_STEP_JSON = 60_000;

export type RunRow = typeof ownerAgentRuns.$inferSelect;
export type SessionRow = typeof ownerAgentSessions.$inferSelect;

const isLive = inArray(ownerAgentRuns.state, [...LIVE_RUN_STATES]);

/** Creates a run and its first session; the same dispatch (parent, call, index) finds its run. */
export async function createRun(
	deps: ServiceDeps,
	input: {
		task_id: string;
		title: string;
		brief: string;
		messages: unknown;
		parent?: { run_id: string; tool_call_id: string; index: number };
		specialist_id?: string;
	},
): Promise<{ run: RunRow; created: boolean }> {
	return inTransaction(deps, async (tx, txDeps) => {
		await requireLiveTask(tx, input.task_id);
		const now = deps.clock.now();
		const inserted = await tx
			.insert(ownerAgentRuns)
			.values({
				id: txDeps.ids.uuid(),
				taskId: input.task_id,
				parentRunId: input.parent?.run_id ?? null,
				parentToolCallId: input.parent?.tool_call_id ?? null,
				parentIndex: input.parent?.index ?? null,
				specialistId: input.specialist_id ?? null,
				title: scrubText(input.title).slice(0, 120),
				brief: scrubText(input.brief).slice(0, MAX_TEXT),
				createdAt: now,
			})
			.onConflictDoNothing()
			.returning();
		const run = inserted[0];
		if (run === undefined) {
			const [existing] = await tx
				.select()
				.from(ownerAgentRuns)
				.where(
					and(
						eq(ownerAgentRuns.parentRunId, input.parent?.run_id ?? ""),
						eq(
							ownerAgentRuns.parentToolCallId,
							input.parent?.tool_call_id ?? "",
						),
						eq(ownerAgentRuns.parentIndex, input.parent?.index ?? -1),
					),
				);
			if (existing === undefined) throw new Error("createRun: lost run");
			return { run: existing, created: false };
		}
		await tx.insert(ownerAgentSessions).values({
			id: txDeps.ids.uuid(),
			runId: run.id,
			seq: 1,
			messages: scrubStored(input.messages),
			createdAt: now,
		});
		if (input.parent !== undefined)
			await recordEvent(tx, deps, {
				task_id: run.taskId,
				run_id: run.id,
				kind: "agent_started",
				speak: `${run.title} has started.`,
			});
		return { run, created: true };
	});
}

export async function getRun(
	deps: ServiceDeps,
	id: string,
): Promise<RunRow | undefined> {
	if (!isUuid(id)) return undefined;
	const [row] = await deps.db
		.select()
		.from(ownerAgentRuns)
		.where(eq(ownerAgentRuns.id, id));
	return row;
}

export async function listRuns(
	deps: ServiceDeps,
	task_id: string,
): Promise<RunRow[]> {
	if (!isUuid(task_id)) return [];
	return deps.db
		.select()
		.from(ownerAgentRuns)
		.where(eq(ownerAgentRuns.taskId, task_id))
		.orderBy(asc(ownerAgentRuns.createdAt), asc(ownerAgentRuns.id))
		.limit(200);
}

/** The run's open session: its latest. */
export async function currentSession(
	deps: ServiceDeps,
	run_id: string,
): Promise<SessionRow | undefined> {
	const [row] = await deps.db
		.select()
		.from(ownerAgentSessions)
		.where(
			and(
				eq(ownerAgentSessions.runId, run_id),
				isNull(ownerAgentSessions.closedAt),
			),
		)
		.orderBy(desc(ownerAgentSessions.seq))
		.limit(1);
	return row;
}

export function listSessions(
	deps: ServiceDeps,
	run_id: string,
): Promise<SessionRow[]> {
	return deps.db
		.select()
		.from(ownerAgentSessions)
		.where(eq(ownerAgentSessions.runId, run_id))
		.orderBy(asc(ownerAgentSessions.seq));
}

/** Saves the checkpoint; with `turn`, in the same transaction as the turn it records. */
export async function saveSession(
	deps: ServiceDeps,
	session_id: string,
	messages: unknown,
	options: { turn?: { run_id: string; tokens: number }; compacted?: true } = {},
): Promise<void> {
	await inTransaction(deps, async (tx) => {
		const [session] = await tx
			.select({ run_id: ownerAgentSessions.runId })
			.from(ownerAgentSessions)
			.where(eq(ownerAgentSessions.id, session_id));
		if (session === undefined || !(await lockLiveTaskOfRun(tx, session.run_id)))
			return;
		await tx
			.update(ownerAgentSessions)
			.set({
				messages: scrubStored(messages),
				...(options.compacted === true
					? { compactions: sql`${ownerAgentSessions.compactions} + 1` }
					: {}),
			})
			.where(eq(ownerAgentSessions.id, session_id));
		if (options.turn !== undefined)
			await tx
				.update(ownerAgentRuns)
				.set({
					turnCount: sql`${ownerAgentRuns.turnCount} + 1`,
					tokens: sql`${ownerAgentRuns.tokens} + ${options.turn.tokens}`,
				})
				.where(eq(ownerAgentRuns.id, options.turn.run_id));
	});
}

/** Closes a session and opens the next one, linked to it, with the written handover. */
export async function openNextSession(
	deps: ServiceDeps,
	prior: SessionRow,
	handover: string,
	messages: unknown,
): Promise<SessionRow> {
	return inTransaction(deps, async (tx, txDeps) => {
		if (!(await lockLiveTaskOfRun(tx, prior.runId))) throw new TaskEndedError();
		const now = deps.clock.now();
		await tx
			.update(ownerAgentSessions)
			.set({ closedAt: now })
			.where(eq(ownerAgentSessions.id, prior.id));
		const [next] = await tx
			.insert(ownerAgentSessions)
			.values({
				id: txDeps.ids.uuid(),
				runId: prior.runId,
				seq: prior.seq + 1,
				priorSessionId: prior.id,
				handover: scrubText(handover).slice(0, MAX_TEXT),
				messages: scrubStored(messages),
				createdAt: now,
			})
			.returning();
		const [run] = await tx
			.select()
			.from(ownerAgentRuns)
			.where(eq(ownerAgentRuns.id, prior.runId));
		if (next === undefined || run === undefined)
			throw new Error("openNextSession: lost session");
		await recordEvent(tx, deps, {
			task_id: run.taskId,
			run_id: run.id,
			kind: "session_handover",
			speak: `${run.title} continues in a fresh session.`,
		});
		return next;
	});
}

/** Moves a live run to a state (a finished run never changes) and refreshes the task's. */
export async function setRunState(
	deps: ServiceDeps,
	run_id: string,
	state: OwnerRunState,
	end: { result_text?: string; error_code?: string } = {},
): Promise<boolean> {
	const finished = !LIVE_RUN_STATES.includes(state);
	return inTransaction(deps, async (tx) => {
		const live = await lockLiveTaskOfRun(tx, run_id);
		const now = deps.clock.now();
		const [run] = await tx
			.update(ownerAgentRuns)
			.set({
				state,
				...(finished ? { finishedAt: now } : {}),
				...(end.result_text === undefined || !live
					? {}
					: { resultText: scrubText(end.result_text).slice(0, MAX_TEXT) }),
				...(end.error_code === undefined
					? {}
					: { errorCode: end.error_code.slice(0, 64) }),
			})
			.where(and(eq(ownerAgentRuns.id, run_id), isLive))
			.returning();
		if (run === undefined) return false;
		if (finished && run.parentRunId !== null)
			await recordEvent(tx, deps, {
				task_id: run.taskId,
				run_id,
				kind: "agent_finished",
				speak: `${run.title} ${state === "done" ? "has finished" : "could not finish"}.`,
			});
		if (!(finished && run.parentRunId === null)) {
			// The task waits only when every run at work waits (a dispatching run is not at work).
			const atWork = await tx
				.select({
					id: ownerAgentRuns.id,
					parent: ownerAgentRuns.parentRunId,
					state: ownerAgentRuns.state,
				})
				.from(ownerAgentRuns)
				.where(and(eq(ownerAgentRuns.taskId, run.taskId), isLive));
			const parents = new Set(atWork.map((r) => r.parent));
			const states = atWork
				.filter((r) => !parents.has(r.id))
				.map((r) => r.state);
			const next: OwnerRunState = states.every((s) => s.startsWith("waiting"))
				? states.includes("waiting_approval")
					? "waiting_approval"
					: "waiting_owner"
				: "running";
			await tx
				.update(ownerAgentTasks)
				.set({ state: states.length === 0 ? "running" : next })
				.where(
					and(
						eq(ownerAgentTasks.id, run.taskId),
						inArray(ownerAgentTasks.state, [...LIVE_RUN_STATES]),
					),
				);
		}
		return true;
	});
}

export async function addRunTime(
	deps: ServiceDeps,
	run_id: string,
	ms: number,
): Promise<number> {
	const [row] = await deps.db
		.update(ownerAgentRuns)
		.set({ activeMs: sql`${ownerAgentRuns.activeMs} + ${Math.round(ms)}` })
		.where(eq(ownerAgentRuns.id, run_id))
		.returning({ total: ownerAgentRuns.activeMs });
	return row?.total ?? 0;
}

export interface StepInput {
	kind: OwnerStepKind;
	tool_name?: string;
	tool_call_id?: string;
	text?: string;
	args?: unknown;
	result?: unknown;
}

const bounded = (value: unknown): unknown =>
	value === undefined
		? null
		: JSON.stringify(value).length > MAX_STEP_JSON
			? { cut: true }
			: value;

export async function appendStep(
	deps: ServiceDeps,
	run: { id: string; taskId: string },
	step: StepInput,
): Promise<void> {
	await inTransaction(deps, async (tx, txDeps) => {
		if (!(await lockLiveTask(tx, run.taskId))) return;
		const [row] = await tx
			.update(ownerAgentRuns)
			.set({ stepCount: sql`${ownerAgentRuns.stepCount} + 1` })
			.where(eq(ownerAgentRuns.id, run.id))
			.returning({ seq: ownerAgentRuns.stepCount });
		if (row === undefined) return;
		// A hash the server handed out in this run stays whole in the steps the owner reads.
		const given =
			step.args === undefined && step.result === undefined
				? new Set<string>()
				: confirmedSha256In(
						(
							await tx
								.select({ messages: ownerAgentSessions.messages })
								.from(ownerAgentSessions)
								.where(
									and(
										eq(ownerAgentSessions.runId, run.id),
										isNull(ownerAgentSessions.closedAt),
									),
								)
								.orderBy(desc(ownerAgentSessions.seq))
								.limit(1)
						)[0]?.messages,
					);
		await tx.insert(ownerAgentSteps).values({
			id: txDeps.ids.uuid(),
			taskId: run.taskId,
			runId: run.id,
			seq: row.seq,
			kind: step.kind,
			toolName: step.tool_name?.slice(0, 100) ?? null,
			toolCallId: step.tool_call_id?.slice(0, 200) ?? null,
			text:
				step.text === undefined
					? null
					: scrubText(step.text).slice(0, MAX_TEXT),
			args: bounded(scrubKeeping(step.args, given)),
			result: bounded(
				scrubKeeping(
					step.result,
					new Set([...given, ...sha256UnderKeys(step.result)]),
				),
			),
			createdAt: deps.clock.now(),
		});
	});
}

export async function listSteps(deps: ServiceDeps, task_id: string) {
	if (!isUuid(task_id)) return [];
	return deps.db
		.select({
			run_id: ownerAgentSteps.runId,
			seq: ownerAgentSteps.seq,
			kind: ownerAgentSteps.kind,
			tool_name: ownerAgentSteps.toolName,
			tool_call_id: ownerAgentSteps.toolCallId,
			text: ownerAgentSteps.text,
			args: ownerAgentSteps.args,
			result: ownerAgentSteps.result,
			created_at: ownerAgentSteps.createdAt,
		})
		.from(ownerAgentSteps)
		.where(eq(ownerAgentSteps.taskId, task_id))
		.orderBy(
			asc(ownerAgentSteps.createdAt),
			asc(ownerAgentSteps.runId),
			asc(ownerAgentSteps.seq),
		)
		.limit(2000);
}

/** Whether a call of this run had already been started (a restart cut it off). */
export async function callWasStarted(
	deps: ServiceDeps,
	run_id: string,
	call_key: string,
): Promise<boolean> {
	const rows = await deps.db
		.select({ seq: ownerAgentSteps.seq })
		.from(ownerAgentSteps)
		.where(
			and(
				eq(ownerAgentSteps.runId, run_id),
				eq(ownerAgentSteps.toolCallId, call_key),
				eq(ownerAgentSteps.kind, "tool_call"),
			),
		)
		.limit(1);
	return rows.length > 0;
}

/** Ends every live run of a task at once (stop). */
export async function endLiveRuns(
	deps: ServiceDeps,
	task_id: string,
	state: "stopped" | "failed",
	error_code: string,
): Promise<void> {
	await deps.db
		.update(ownerAgentRuns)
		.set({ state, errorCode: error_code, finishedAt: deps.clock.now() })
		.where(and(eq(ownerAgentRuns.taskId, task_id), isLive));
}
