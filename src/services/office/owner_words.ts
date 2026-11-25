import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { ownerAgentQuestions, ownerAgentTasks } from "../../db/schema.js";
import { type Quote, quotesIn } from "../../domain/office/owner_words.js";
import { isUuid, type ServiceDeps } from "../deps.js";

/*
 * Where a price came from. The owner's own form is the owner's word; an agent has to quote
 * what the owner typed or said in this conversation, or answered to a question.
 */

export type Origin =
	| { readonly kind: "owner_page" }
	| { readonly kind: "agent"; readonly task_id: string };

export const OWNER_PAGE: Origin = { kind: "owner_page" };
/** Kept as the line's words when the owner typed the amount into a form. */
export const ENTERED = "entered by the owner";
/** Ends a refusal's first sentence: why words that hold the amount may still not state it. */
export const NOT_PLAIN =
	", said plainly where they said it (what they deny, ask about or say in two ways does not count).";

/**
 * What the owner said in the task's conversation, oldest first (the newest 500 of each kind). A standing task's text was written by a model
 * when it set the schedule, so it is not the owner speaking; their answers in that task are.
 */
export async function ownerMessages(
	deps: ServiceDeps,
	task_id: string,
): Promise<string[]> {
	if (!isUuid(task_id)) return [];
	const [task] = await deps.db
		.select({ conversation: ownerAgentTasks.conversationId })
		.from(ownerAgentTasks)
		.where(eq(ownerAgentTasks.id, task_id));
	if (task === undefined) return [];
	const tasks = await deps.db
		.select({
			id: ownerAgentTasks.id,
			request: ownerAgentTasks.request,
			source: ownerAgentTasks.source,
			at: ownerAgentTasks.createdAt,
		})
		.from(ownerAgentTasks)
		.where(eq(ownerAgentTasks.conversationId, task.conversation))
		.orderBy(desc(ownerAgentTasks.createdAt))
		.limit(500);
	const answers = await deps.db
		.select({
			answer: ownerAgentQuestions.answer,
			at: ownerAgentQuestions.answeredAt,
			asked: ownerAgentQuestions.createdAt,
		})
		.from(ownerAgentQuestions)
		.where(
			and(
				inArray(
					ownerAgentQuestions.taskId,
					tasks.map((t) => t.id),
				),
				isNotNull(ownerAgentQuestions.answer),
			),
		)
		.orderBy(desc(ownerAgentQuestions.answeredAt))
		.limit(500);
	/* At the same instant the request comes before its answer. */
	return [
		...tasks.flatMap((t) =>
			t.source === "schedule" ? [] : [{ text: t.request, at: t.at }],
		),
		...answers.flatMap((a) =>
			a.answer === null ? [] : [{ text: a.answer, at: a.at ?? a.asked }],
		),
	]
		.sort((a, b) => a.at.getTime() - b.at.getTime())
		.map((m) => m.text);
}

/**
 * Where the owner said it, for an agent: what is around a quote can deny it. An amount or a tax
 * class is judged on these (statesAmount and the others), never on the excerpt alone.
 */
export async function ownerQuotes(
	deps: ServiceDeps,
	origin: Extract<Origin, { kind: "agent" }>,
	excerpt: string,
): Promise<Quote[]> {
	return quotesIn(excerpt, await ownerMessages(deps, origin.task_id));
}

/** The owner really said it: typed on their page, or quoted from this conversation. */
export async function ownerSaid(
	deps: ServiceDeps,
	origin: Origin,
	excerpt: string,
): Promise<boolean> {
	return (
		origin.kind === "owner_page" ||
		(await ownerQuotes(deps, origin, excerpt)).length > 0
	);
}
