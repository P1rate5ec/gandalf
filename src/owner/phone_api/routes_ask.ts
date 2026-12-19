import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
	CONVERSATIONS_PAGE_MAX,
	listPhoneConversations,
	phoneConversation,
} from "../../services/owner/agent_conversations.js";
import { type PhoneContext, send } from "./app.js";
import { idParam } from "./schemas.js";
import { clean, cleanOrNull, iso, isoOrNull } from "./shapes.js";

/*
 * OWNER ONLY. The phone's past chats with the assistant (lane phoneroutes, D-177, contract section
 * "chats"): the list behind the drawer's Recent, and one chat's turns so that it can be opened
 * again after the app was closed, or after the owner looked at another chat while Gandalf was still
 * working (FL-301, FL-302). Read only; behind the paired device's token like every route here.
 */

/** The states a phone knows (`AskTask.state`); anything else the computer has is shown as failed. */
export const ASK_STATES: ReadonlySet<string> = new Set([
	"running",
	"waiting_approval",
	"waiting_owner",
	"done",
	"failed",
	"stopped",
]);
const askState = (state: string) => (ASK_STATES.has(state) ? state : "failed");

export const TITLE_MAX = 80;
const DEFAULT_PAGE = 20;

/** One line of what was asked first: no card number, no line breaks, cut with an ellipsis. */
export function chatTitle(request: string): string {
	const one = clean(request).replace(/\s+/g, " ").trim();
	if (one === "") return "Chat";
	return one.length > TITLE_MAX ? `${one.slice(0, TITLE_MAX - 1)}…` : one;
}

const CURSOR =
	/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

const listQuery = z.strictObject({
	limit: z.coerce.number().int().min(1).max(CONVERSATIONS_PAGE_MAX).optional(),
	before: z.string().regex(CURSOR).optional(),
});

export function registerAsk(app: FastifyInstance, ctx: PhoneContext): void {
	const { services } = ctx;

	app.get("/ask/conversations", async (req, reply) => {
		const query = listQuery.safeParse(req.query);
		if (!query.success)
			return send(
				reply,
				400,
				"bad_request",
				`Send limit (1 to ${CONVERSATIONS_PAGE_MAX}) and before (the last answer's next_before), or neither.`,
			);
		const limit = query.data.limit ?? DEFAULT_PAGE;
		const cursor =
			query.data.before === undefined
				? undefined
				: CURSOR.exec(query.data.before);
		const at = cursor ? new Date(cursor[1] ?? "") : undefined;
		if (at !== undefined && Number.isNaN(at.getTime()))
			return send(reply, 400, "bad_request", "That page marker is not a time.");
		// One more than asked: whether there is a next page.
		const rows = await listPhoneConversations(services, {
			limit: Math.min(limit + 1, CONVERSATIONS_PAGE_MAX + 1),
			...(at === undefined || !cursor
				? {}
				: { before: { last_at: at, id: cursor[2] ?? "" } }),
		});
		const page = rows.slice(0, limit);
		const last = page.at(-1);
		return {
			conversations: page.map((c) => ({
				id: c.id,
				title: chatTitle(c.first_request),
				last_at: iso(c.last_at),
				turns: c.turns,
				state: askState(c.state),
			})),
			next_before:
				rows.length > limit && last !== undefined
					? `${iso(last.last_at)}_${last.id}`
					: null,
		};
	});

	app.get<{ Params: { id: string } }>(
		"/ask/conversations/:id",
		async (req, reply) => {
			const id = idParam.safeParse(req.params);
			const chat = id.success
				? await phoneConversation(services, id.data.id)
				: undefined;
			if (chat === undefined)
				return send(reply, 404, "not_found", "There is no such chat.");
			return {
				conversation_id: id.data?.id,
				turns: chat.turns.map((t) => ({
					task_id: t.task_id,
					text: clean(t.request),
					asked_at: iso(t.created_at),
					state: askState(t.state),
					reply: cleanOrNull(t.final_text),
					finished_at: isoOrNull(t.finished_at),
				})),
				more: chat.more,
			};
		},
	);
}
