// Live calls (contract section "livecalls", D-165): the calls and chats the receptionist is in right
// now, the owner's word into them, missed-call text-back, and a reply by text from a thread.
// The phone polls; nothing here reaches a call directly. The computer queues the owner's word and the
// receptionist carries it out at the call's next turn, after its own checks.

export type LiveChannel = "call" | "web_chat" | "sms";

export type LiveCallSummary = {
	id: string;
	channel: LiveChannel;
	started_at: string;
	last_at: string;
	from: string | null;
	contact_id: string | null;
	contact: string | null;
	urgent: boolean;
	simulated: boolean;
	/** What the caller seems to want, in one line, read by code from what the call stored. */
	intent: string;
	/** The receptionist has put the owner in this web chat. */
	taken_over: boolean;
};

export type LiveRequestKind = "say" | "wrap_up" | "take_over" | "hand_back";
export type LiveRequestState = "waiting" | "said" | "refused" | "not_reached";

export type LiveRequest = {
	id: string;
	kind: LiveRequestKind;
	text: string | null;
	at: string;
	state: LiveRequestState;
	reason: string | null;
	reason_words: string | null;
};

export type LiveTurn = { seq: number; role: "caller" | "assistant"; text: string; at: string };

export type LiveCallView = LiveCallSummary & {
	live: boolean;
	ended_at: string | null;
	intent_lines: string[];
	/** Only turns after `after`, oldest first. */
	turns: LiveTurn[];
	/** Poll again with this as `after`. */
	last_seq: number;
	requests: LiveRequest[];
	can: { callback: boolean; say: boolean; take_over: boolean; hand_back: boolean };
};

export type LiveAsked = { request_id: string; state: "waiting"; task_id?: string };

export type TextBackSending = "owner_approves_each" | "automatic";

export type TextBackView = {
	on: boolean;
	sending: TextBackSending;
	words: { body: string; version: number } | null;
	/** Suggested words to start from, never sent unless saved. */
	starter: string;
	wait_minutes: number | null;
	quiet_hours: { start: string; end: string } | null;
	/** Text-backs waiting for the owner's yes in Approve. */
	waiting: number;
	/** Why nothing would go now, in plain words; empty when it can. */
	blockers: { code: string; words: string }[];
};

export type ReplyDrafted = { approval_id: string; state: "awaiting_approval"; body: string; in_reply_to: string };

export type LiveCallsApi = {
	live(): Promise<{ calls: LiveCallSummary[] }>;
	/** `after`: the last turn seen; the answer carries only newer turns. */
	liveCall(id: string, after?: number): Promise<LiveCallView>;
	/** "I'll call them back now": a callback task, and the receptionist wraps up politely. */
	liveCallback(id: string): Promise<LiveAsked>;
	/** A line for the receptionist to say or write; at most 300 characters, no figures. */
	liveSay(id: string, text: string): Promise<LiveAsked>;
	/** Web chat only. */
	liveTakeOver(id: string): Promise<LiveAsked>;
	liveHandBack(id: string): Promise<LiveAsked>;
	textBack(): Promise<TextBackView>;
	setTextBack(change: { on?: boolean; sending?: TextBackSending }): Promise<TextBackView>;
	/** Saving the words is the owner's approval of them. 422 bad_words: the message says why. */
	saveTextBackWords(body: string): Promise<TextBackView>;
	/** A text reply to the contact's last text: a draft that waits in Approve. */
	replyInThread(contactId: string, body: string): Promise<ReplyDrafted>;
};

/** The longest line the owner can send into a call. */
export const LIVE_LINE_MAX = 300;

/** How often the phone asks for the list, and for one call's new words. */
export const LIVE_LIST_POLL_MS = 4_000;
export const LIVE_CALL_POLL_MS = 2_000;

export const CHANNEL_WORDS: Record<LiveChannel, string> = { call: "Call", web_chat: "Web chat", sms: "Text" };

export const REQUEST_WORDS: Record<LiveRequestKind, string> = {
	say: "Line to say",
	wrap_up: "You'll call them back",
	take_over: "You took the chat over",
	hand_back: "You handed the chat back",
};

export const REQUEST_STATE_WORDS: Record<LiveRequestState, string> = {
	waiting: "Waiting for the next turn",
	said: "Done",
	refused: "Not said",
	not_reached: "The call ended first",
};

/** A computer from before live calls answers 404 on /live and /text-back. */
export const LIVE_OLD_COMPUTER = "This computer doesn't have live calls yet. Update Gandalf on the computer, then look again.";
