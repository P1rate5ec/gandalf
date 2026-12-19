import { and, desc, eq, sql } from "drizzle-orm";
import { ownerAgentTasks } from "../../db/schema.js";
import { isUuid, type ServiceDeps } from "../deps.js";

/*
 * The owner's chats with the assistant, read from the tasks they are made of (no table of their
 * own: tasks asked one after another in one chat share a conversation id). Read only. Listed for
 * the owner's phone (lane phoneroutes, D-177): only chats in which the phone asked something, so
 * that a routine's run or a chat on the computer's page is not shown as the phone's own.
 */

export const PHONE_SOURCE = "owner_phone";
export const CONVERSATIONS_PAGE_MAX = 50;
export const CONVERSATION_TURNS_MAX = 100;

export interface ConversationSummary {
	readonly id: string;
	/** What the owner asked first (already scrubbed of card numbers when stored). */
	readonly first_request: string;
	/** The newest task's start or end, whichever is later; to the millisecond. */
	readonly last_at: Date;
	readonly turns: number;
	/** The newest task's state. */
	readonly state: string;
}

export interface ConversationCursor {
	readonly last_at: Date;
	readonly id: string;
}

/** Newest activity first; `before` is the last row of the page before. */
export async function listPhoneConversations(
	deps: ServiceDeps,
	options: { limit: number; before?: ConversationCursor },
): Promise<ConversationSummary[]> {
	// One above the page: the route reads one more to know whether a next page exists.
	const limit = Math.min(
		Math.max(1, Math.floor(options.limit)),
		CONVERSATIONS_PAGE_MAX + 1,
	);
	const t = ownerAgentTasks;
	// Milliseconds: the cursor travels as an ISO time, which carries no more.
	const lastAt = sql<Date>`date_trunc('milliseconds', max(coalesce(${t.finishedAt}, ${t.createdAt})))`;
	const before = options.before;
	const rows = await deps.db
		.select({
			id: t.conversationId,
			first_request: sql<string>`(array_agg(${t.request} order by ${t.createdAt}, ${t.id}))[1]`,
			last_at: lastAt.mapWith(t.createdAt),
			turns: sql<number>`count(*)::int`,
			state: sql<string>`(array_agg(${t.state} order by ${t.createdAt} desc, ${t.id} desc))[1]`,
		})
		.from(t)
		.groupBy(t.conversationId)
		.having(
			and(
				sql`bool_or(${t.source} = ${PHONE_SOURCE})`,
				before === undefined
					? undefined
					: sql`(${lastAt}, ${t.conversationId}) < (${before.last_at.toISOString()}::timestamptz, ${before.id}::uuid)`,
			),
		)
		.orderBy(desc(lastAt), desc(t.conversationId))
		.limit(limit);
	return rows;
}

export interface ConversationTurn {
	readonly task_id: string;
	readonly request: string;
	readonly state: string;
	readonly final_text: string | null;
	readonly created_at: Date;
	readonly finished_at: Date | null;
}

/**
 * One of the phone's chats, oldest turn first (the newest CONVERSATION_TURNS_MAX; `more` says
 * older ones were left out). Undefined: no such chat, or the phone never asked in it.
 */
export async function phoneConversation(
	deps: ServiceDeps,
	conversation_id: string,
): Promise<{ turns: ConversationTurn[]; more: boolean } | undefined> {
	if (!isUuid(conversation_id)) return undefined;
	const t = ownerAgentTasks;
	const [phone] = await deps.db
		.select({ id: t.id })
		.from(t)
		.where(
			and(eq(t.conversationId, conversation_id), eq(t.source, PHONE_SOURCE)),
		)
		.limit(1);
	if (phone === undefined) return undefined;
	const rows = await deps.db
		.select({
			task_id: t.id,
			request: t.request,
			state: t.state,
			final_text: t.finalText,
			created_at: t.createdAt,
			finished_at: t.finishedAt,
		})
		.from(t)
		.where(eq(t.conversationId, conversation_id))
		.orderBy(desc(t.createdAt), desc(t.id))
		.limit(CONVERSATION_TURNS_MAX + 1);
	const more = rows.length > CONVERSATION_TURNS_MAX;
	return { turns: rows.slice(0, CONVERSATION_TURNS_MAX).reverse(), more };
}
