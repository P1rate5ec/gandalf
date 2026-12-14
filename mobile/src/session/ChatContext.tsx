import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from "react";
import type { AskState, AskStep } from "../api/types";
import { redactCards } from "../lib/format";

/*
 * The conversations of this app session, for the drawer's "Recent" list (D-170). The computer has no
 * route that lists past conversations, and the redesign adds no API, so they are kept in memory only:
 * nothing is written to the phone, and they are gone when the app is closed (FL-301). A card number
 * never reaches the list (titles and words are redacted when stored).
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
};

const MAX_CHATS = 12;
let seq = 0;
export function newChatId(): string {
	seq += 1;
	return `chat_${Date.now().toString(36)}_${seq}`;
}

const NOOP: Chats = { chats: [], activeId: null, openSeq: 0, newChat: () => {}, openChat: () => {}, save: () => {}, get: () => undefined };
const Ctx = createContext<Chats>(NOOP);

export function useChats(): Chats {
	return useContext(Ctx);
}

export function titleOf(msgs: ChatMsg[]): string {
	const first = msgs.find((m) => m.who === "me")?.text ?? "New chat";
	const one = redactCards(first).replace(/\s+/g, " ").trim();
	return one.length > 48 ? `${one.slice(0, 47)}…` : one;
}

export function ChatProvider({ children }: { children: ReactNode }) {
	const [chats, setChats] = useState<Chat[]>([]);
	const [activeId, setActiveId] = useState<string | null>(null);
	const [openSeq, setOpenSeq] = useState(0);

	const save = useCallback((c: Omit<Chat, "updatedAt">) => {
		if (!c.msgs.some((m) => m.who === "me")) return;
		const stored: Chat = { ...c, title: redactCards(c.title), msgs: c.msgs.map((m) => ({ ...m, text: redactCards(m.text) })), updatedAt: Date.now() };
		setChats((prev) => [stored, ...prev.filter((x) => x.id !== c.id)].slice(0, MAX_CHATS));
	}, []);
	const newChat = useCallback(() => {
		setActiveId(null);
		setOpenSeq((n) => n + 1);
	}, []);
	const openChat = useCallback((id: string) => {
		setActiveId(id);
		setOpenSeq((n) => n + 1);
	}, []);
	const get = useCallback((id: string) => chats.find((c) => c.id === id), [chats]);

	const value = useMemo(() => ({ chats, activeId, openSeq, newChat, openChat, save, get }), [chats, activeId, openSeq, newChat, openChat, save, get]);
	return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
