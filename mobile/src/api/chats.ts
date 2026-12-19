// Contract section "chats" (lane phoneroutes, D-177): the phone's past chats with the assistant, read
// from the computer, so that the drawer's Recent survives closing the app and an answer that came
// while another chat was open is there when its chat is opened again (FL-301, FL-302).

import type { AskState } from "./types";

/** One chat in `GET /ask/conversations`: its first question as one line, and its last activity. */
export type AskConversation = { id: string; title: string; last_at: string; turns: number; state: AskState };

/** One question and its answer (`GET /ask/conversations/:id`), oldest first. */
export type AskTurn = { task_id: string; text: string; asked_at: string; state: AskState; reply: string | null; finished_at: string | null };

export type AskConversationPage = { conversations: AskConversation[]; next_before: string | null };
export type AskConversationView = { conversation_id: string; turns: AskTurn[]; more: boolean };

export interface ChatsApi {
	askConversations(opts?: { before?: string; limit?: number }): Promise<AskConversationPage>;
	askConversation(id: string): Promise<AskConversationView>;
}
