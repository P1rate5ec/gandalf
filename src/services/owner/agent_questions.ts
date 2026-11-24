import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { ownerAgentQuestions, ownerAgentRuns } from "../../db/schema.js";
import type { DecidedVia } from "../../domain/owner_agent/vocabulary.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import { recordAudit } from "../audit.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";
import { recordEvent } from "./agent_events.js";
import { requireLiveTask } from "./agent_live.js";
import { scrubText } from "./agent_redact.js";
import { saveSession, setRunState } from "./agent_runs.js";

/*
 * Questions an agent asks the owner. A question has no expiry: it is answered or withdrawn
 * with its task, and silence is never a yes. An answer is text for the agent that asked; it
 * approves nothing (approvals are rows of their own).
 */

const MAX_QUESTION = 1000;
const MAX_ANSWER = 4000;

export type QuestionRow = typeof ownerAgentQuestions.$inferSelect;

/**
 * The question, the run's checkpoint, its waiting state and the event, in one transaction. The
 * same call finds its own question again after a restart.
 */
export async function askOwner(
	deps: ServiceDeps,
	input: {
		task_id: string;
		run_id: string;
		tool_call_id: string;
		question: string;
		wait: boolean;
		checkpoint?: { session_id: string; messages: unknown };
	},
): Promise<QuestionRow> {
	return inTransaction(deps, async (tx, txDeps) => {
		const [existing] = await tx
			.select()
			.from(ownerAgentQuestions)
			.where(
				and(
					eq(ownerAgentQuestions.runId, input.run_id),
					eq(ownerAgentQuestions.toolCallId, input.tool_call_id),
				),
			);
		if (existing !== undefined) return existing;
		await requireLiveTask(tx, input.task_id);
		const [run] = await tx
			.select({ title: ownerAgentRuns.title })
			.from(ownerAgentRuns)
			.where(eq(ownerAgentRuns.id, input.run_id));
		const [row] = await tx
			.insert(ownerAgentQuestions)
			.values({
				id: txDeps.ids.uuid(),
				taskId: input.task_id,
				runId: input.run_id,
				toolCallId: input.tool_call_id,
				question: scrubText(input.question).slice(0, MAX_QUESTION),
				createdAt: deps.clock.now(),
			})
			.returning();
		if (row === undefined) throw new Error("askOwner: not stored");
		if (input.checkpoint !== undefined)
			await saveSession(
				txDeps,
				input.checkpoint.session_id,
				input.checkpoint.messages,
			);
		if (input.wait) await setRunState(txDeps, input.run_id, "waiting_owner");
		await recordEvent(tx, deps, {
			task_id: input.task_id,
			run_id: input.run_id,
			kind: "question",
			ref_id: row.id,
			speak: `${run?.title ?? "An agent"} asks: ${row.question}`,
		});
		return row;
	});
}

export async function getQuestion(
	deps: ServiceDeps,
	id: string,
): Promise<QuestionRow | undefined> {
	if (!isUuid(id)) return undefined;
	const [row] = await deps.db
		.select()
		.from(ownerAgentQuestions)
		.where(eq(ownerAgentQuestions.id, id));
	return row;
}

/** Open questions, oldest first: the order the owner hears and answers them in. */
export function openQuestions(
	deps: ServiceDeps,
	run_id?: string,
): Promise<QuestionRow[]> {
	return deps.db
		.select()
		.from(ownerAgentQuestions)
		.where(
			and(
				eq(ownerAgentQuestions.state, "open"),
				run_id === undefined
					? undefined
					: eq(ownerAgentQuestions.runId, run_id),
			),
		)
		.orderBy(asc(ownerAgentQuestions.createdAt), asc(ownerAgentQuestions.id))
		.limit(100);
}

/** Every question of a run, oldest first: kept verbatim through a compaction. */
export function questionsOfRun(
	deps: ServiceDeps,
	run_id: string,
): Promise<QuestionRow[]> {
	return deps.db
		.select()
		.from(ownerAgentQuestions)
		.where(eq(ownerAgentQuestions.runId, run_id))
		.orderBy(asc(ownerAgentQuestions.createdAt), asc(ownerAgentQuestions.id))
		.limit(100);
}

/** The owner's reply. Once; a second answer is refused. */
export async function answerQuestion(
	deps: ServiceDeps,
	input: { question_id: string; answer: string; via: DecidedVia },
): Promise<Result<QuestionRow, { code: "not_found" | "not_open" | "empty" }>> {
	if (!isUuid(input.question_id)) return err({ code: "not_found" });
	const answer = scrubText(input.answer).trim().slice(0, MAX_ANSWER);
	if (answer === "") return err({ code: "empty" });
	return inTransaction(deps, async (tx) => {
		const now = deps.clock.now();
		const [row] = await tx
			.update(ownerAgentQuestions)
			.set({
				state: "answered",
				answer,
				answeredAt: now,
				answeredVia: input.via,
			})
			.where(
				and(
					eq(ownerAgentQuestions.id, input.question_id),
					eq(ownerAgentQuestions.state, "open"),
				),
			)
			.returning();
		if (row === undefined) return err({ code: "not_open" as const });
		await recordEvent(tx, deps, {
			task_id: row.taskId,
			run_id: row.runId,
			kind: "question_answered",
			ref_id: row.id,
			speak: "Thanks.",
		});
		await recordAudit(tx, {
			actor_type: "owner",
			action: "owner_question_answered",
			entity_type: "owner_agent_question",
			entity_id: row.id,
			data: { via: input.via, task_id: row.taskId },
			at: now,
		});
		return ok(row);
	});
}

/** Answered questions whose answer has not reached the run yet. */
export function undeliveredAnswers(
	deps: ServiceDeps,
	run_id: string,
): Promise<QuestionRow[]> {
	return deps.db
		.select()
		.from(ownerAgentQuestions)
		.where(
			and(
				eq(ownerAgentQuestions.runId, run_id),
				eq(ownerAgentQuestions.state, "answered"),
				isNull(ownerAgentQuestions.deliveredAt),
			),
		)
		.orderBy(asc(ownerAgentQuestions.createdAt));
}

/** After the answer is in the run's saved session: told twice is safe, never told is not. */
export async function markDelivered(
	deps: ServiceDeps,
	ids: readonly string[],
): Promise<void> {
	if (ids.length === 0) return;
	await deps.db
		.update(ownerAgentQuestions)
		.set({ deliveredAt: deps.clock.now() })
		.where(inArray(ownerAgentQuestions.id, [...ids]));
}

export async function withdrawQuestions(
	deps: ServiceDeps,
	task_id: string,
): Promise<void> {
	await deps.db
		.update(ownerAgentQuestions)
		.set({ state: "withdrawn" })
		.where(
			and(
				eq(ownerAgentQuestions.taskId, task_id),
				eq(ownerAgentQuestions.state, "open"),
			),
		);
}
