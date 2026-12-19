import { createContext, type ReactNode, useCallback, useContext, useMemo, useRef, useState } from "react";
import type { AskConversation, AskTurn, ChatsApi } from "../api/chats";
import type { AskState, AskStep } from "../api/types";
import { redactCards } from "../lib/format";

/*
 * The conversations for the drawer's "Recent" list (D-170). Since lane phoneroutes (D-177) the list is
 * read from the computer (`GET /ask/conversations`), so it survives closing the app (FL-301), and a
 * chat is read again from the computer when it is opened (FL-302). The chats of this app session are
 * still kept in memory as before: they are what is shown when the computer can't be reached or is
 * older than the route. Nothing is written to the phone; a card number never reaches the list.
 */

export type ChatStep = AskStep;
export type ChatMsg = { id: string; who: "me" | "gandalf" | "system"; text: string; state?: AskState; steps?: ChatStep[] };
export type Chat = { id: string; title: string; conversationId?: string; msgs: ChatMsg[]; updatedAt: number };

type Chats = {
	chats: Chat[];
	/** The chat Home shows; null is a new, empty chat. */
	activeId: string | null;
	/** Bumped on every request to show a chat, so Home reloads even for the same id. */
	openSeq: number;
	newChat: () => void;
	openChat: (id: string) => void;
	save: (chat: Omit<Chat, "updatedAt">) => void;
	get: (id: string) => Chat | undefined;
	/** Reads the computer's list of chats; when it can't, the list of this session stays as it is. */
	refresh: (api: ChatsApi) => Promise<void>;
	/** The computer has older chats than those listed. */
	hasOlder: boolean;
	older: (api: ChatsApi) => Promise<void>;
	/** Whether the list on screen includes the computer's: false until it answered once. */
	fromComputer: boolean;
};

/** The id of a chat known only from the computer's list. */
export const remoteChatId = (conversationId: string) => `srv_${conversationId}`;

/** What Gandalf's side of a finished (or waiting) question reads as in the chat. */
export function answerMsg(tk: { task_id: string; state: AskState; reply: string | null; steps?: AskStep[] }): ChatMsg | null {
	if (tk.state === "running") return null;
	const words: Record<AskState, string> = {
		running: "",
		done: tk.reply ?? "Done.",
		waiting_owner: tk.reply ?? "Gandalf has a question for you. Answer it above.",
		waiting_approval: "This needs your OK first. It's waiting in Approvals.",
		failed: tk.reply ?? "Gandalf couldn't finish that. Nothing was changed.",
		stopped: "Stopped. Nothing more will be done.",
	};
	const who = tk.state === "done" || tk.state === "waiting_owner" ? "gandalf" : "system";
	return {
		id: `r_${tk.task_id}:${tk.state}`,
		who,
		text: words[tk.state],
		state: tk.state,
		steps: who === "gandalf" && tk.steps && tk.steps.length > 0 ? tk.steps : undefined,
	};
}

const STILL_LIVE: AskState[] = ["running", "waiting_owner", "waiting_approval"];

/**
 * A chat as the computer has it, for the screen: each question and its answer, oldest first; the
 * last turn when the computer is still on it (the screen watches it again); and the answers already
 * shown, so that watching does not show one twice.
 */
export function chatOfTurns(turns: readonly AskTurn[]): { msgs: ChatMsg[]; live: AskTurn | null; settled: string[] } {
	const msgs: ChatMsg[] = [];
	const settled: string[] = [];
	for (const turn of turns) {
		msgs.push({ id: `q_${turn.task_id}`, who: "me", text: redactCards(turn.text) });
		const answer = answerMsg(turn);
		if (answer) {
			msgs.push({ ...answer, text: redactCards(answer.text) });
			settled.push(`${turn.task_id}:${turn.state}`);
		}
	}
	const last = turns[turns.length - 1];
	return { msgs, live: last && STILL_LIVE.includes(last.state) ? last : null, settled };
}

const MAX_CHATS = 12;
let seq = 0;
export function newChatId(): string {
	seq += 1;
	return `chat_${Date.now().toString(36)}_${seq}`;
}

const NOOP: Chats = {
	chats: [],
	activeId: null,
	openSeq: 0,
	newChat: () => {},
	openChat: () => {},
	save: () => {},
	get: () => undefined,
	refresh: async () => {},
	hasOlder: false,
	older: async () => {},
	fromComputer: false,
};
const Ctx = createContext<Chats>(NOOP);

export function useChats(): Chats {
	return useContext(Ctx);
}

export function titleOf(msgs: ChatMsg[]): string {
	const first = msgs.find((m) => m.who === "me")?.text ?? "New chat";
	const one = redactCards(first).replace(/\s+/g, " ").trim();
	return one.length > 48 ? `${one.slice(0, 47)}…` : one;
}

const ofComputer = (c: AskConversation): Chat => ({
	id: remoteChatId(c.id),
	title: redactCards(c.title),
	conversationId: c.id,
	msgs: [],
	updatedAt: Date.parse(c.last_at) || 0,
});

export function ChatProvider({ children }: { children: ReactNode }) {
	/** The chats of this app session, in memory. */
	const [local, setLocal] = useState<Chat[]>([]);
	/** The computer's list, newest first; null until it answered. */
	const [remote, setRemote] = useState<AskConversation[] | null>(null);
	const [nextBefore, setNextBefore] = useState<string | null>(null);
	const [activeId, setActiveId] = useState<string | null>(null);
	const [openSeq, setOpenSeq] = useState(0);
	const asked = useRef(0);

	const save = useCallback((c: Omit<Chat, "updatedAt">) => {
		if (!c.msgs.some((m) => m.who === "me")) return;
		const stored: Chat = { ...c, title: redactCards(c.title), msgs: c.msgs.map((m) => ({ ...m, text: redactCards(m.text) })), updatedAt: Date.now() };
		setLocal((prev) => [stored, ...prev.filter((x) => x.id !== c.id)].slice(0, MAX_CHATS));
	}, []);
	const newChat = useCallback(() => {
		setActiveId(null);
		setOpenSeq((n) => n + 1);
	}, []);
	const openChat = useCallback((id: string) => {
		setActiveId(id);
		setOpenSeq((n) => n + 1);
	}, []);

	const refresh = useCallback(async (api: ChatsApi) => {
		const mine = ++asked.current;
		try {
			const page = await api.askConversations();
			if (mine !== asked.current) return;
			setRemote(page.conversations);
			setNextBefore(page.next_before);
		} catch {
			// Unreachable, or a computer from before this route: what the phone has stays.
		}
	}, []);
	const older = useCallback(
		async (api: ChatsApi) => {
			if (nextBefore === null) return;
			const mine = ++asked.current;
			try {
				const page = await api.askConversations({ before: nextBefore });
				if (mine !== asked.current) return;
				setRemote((prev) => {
					const have = new Set((prev ?? []).map((c) => c.id));
					return [...(prev ?? []), ...page.conversations.filter((c) => !have.has(c.id))];
				});
				setNextBefore(page.next_before);
			} catch {
				// The list stays as it is; the row to ask again stays too.
			}
		},
		[nextBefore],
	);

	// One list: this session's chats (they hold their words), then the computer's that are not among
	// them, newest first.
	const chats = useMemo(() => {
		const mine = new Set(local.map((c) => c.conversationId).filter(Boolean));
		const rest = (remote ?? []).filter((c) => !mine.has(c.id)).map(ofComputer);
		return [...local, ...rest].sort((a, b) => b.updatedAt - a.updatedAt);
	}, [local, remote]);
	const get = useCallback((id: string) => chats.find((c) => c.id === id), [chats]);

	const value = useMemo(
		() => ({ chats, activeId, openSeq, newChat, openChat, save, get, refresh, hasOlder: nextBefore !== null, older, fromComputer: remote !== null }),
		[chats, activeId, openSeq, newChat, openChat, save, get, refresh, nextBefore, older, remote],
	);
	return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
