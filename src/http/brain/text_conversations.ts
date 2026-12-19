import type { Logger } from "pino";
import { classifyInbound } from "../../domain/automations/engine/stops.js";
import {
	type EmergencyLexicon,
	screenForEmergency,
} from "../../domain/safety/index.js";
import { WEB_CHAT_PROVIDER } from "../../domain/shared/web_forms.js";
import type { CallAction, OutputEvent } from "../../receptionist/types.js";
import { appendTurn, endCall, startCall } from "../../services/calls.js";
import type { ServiceDeps } from "../../services/deps.js";
import { upsertTaskForCall } from "../../services/intake.js";
import { heldWebChats } from "../../services/live_requests.js";
import {
	hasTextOptOut,
	recordTextConsent,
} from "../../services/text_opt_out.js";
import { raiseUrgent } from "../../services/urgent.js";
import { BrainHttpError } from "./errors.js";
import type { LiveCalls } from "./live_calls.js";
import { endWithoutSession } from "./session_lost.js";

/**
 * Text conversations (sms, web chat) over the live sessions of the brain: each is one session of
 * the same kernel, tools, tiers and read-backs as a call. SINGLE-PROCESS STATE, as live_calls.ts.
 *
 * - One message at a time per conversation, in order; a repeated message_id gets its first answer.
 * - A read-back can be agreed to only by a message whose `in_reply_to` is the last reply's
 *   turn_id: that is the transport's word that the reply was delivered before it was answered.
 * - STOP, START and HELP are decided here by code, before any model (stops.ts).
 * - A session that went idle is gone, read-back included; the next message starts a new one.
 * - D-189: a web chat the owner holds is the one thing rebuilt after a restart (`restoreHeld`),
 *   from the call's own rows, so the receptionist stays quiet in it until he hands it back.
 */
export interface TextMessage {
	channel: "sms" | "web_chat";
	conversation_id: string;
	message_id: string;
	/** A valid E.164 number for sms; always null for web chat. */
	from_e164: string | null;
	text: string;
	in_reply_to: string | null;
}

export interface TextReply {
	call_id: string | null;
	/** The reply to name in `in_reply_to`; null when nothing is to be sent. */
	turn_id: string | null;
	replies: string[];
	ended: boolean;
	stopped: boolean;
}

interface TextSession {
	call_id: string;
	/** Turns sent but not yet reported as delivered, oldest first. */
	sent: { turn_id: string; text: string }[];
	last_turn: string | null;
	awaits_digits: boolean;
}

interface Conversation {
	from_e164: string | null;
	tail: Promise<unknown>;
	seen: Map<string, Promise<TextReply>>;
	session: TextSession | undefined;
}

export interface TextConversationsDeps {
	readonly services: ServiceDeps;
	readonly calls: () => LiveCalls;
	readonly lexicon: EmergencyLexicon;
	readonly logger?: Logger | undefined;
}

export const TEXT_LINES = {
	stopped:
		"You won't get any more automated texts from us. Reply START to turn them back on.",
	chat_closed: "This chat is closed.",
	started: "Automated replies are back on. How can we help?",
	help: "This is an automated assistant. Tell us what you need and the team will get your message. Reply STOP to stop these texts.",
	how_to_stop: "Reply STOP to stop these texts.",
} as const;

const START_WORD = /^\s*(?:start|unstop)\s*[.!]?\s*$/iu;
const DIGITS = /^[\d\s().-]{1,40}#?$/u;
const MAX_CONVERSATIONS = 1000;
const MAX_SEEN = 50;
const MAX_STOPPED_TASK_CHARS = 1000;

export class TextConversations {
	private readonly byKey = new Map<string, Conversation>();

	constructor(private readonly deps: TextConversationsDeps) {}

	handle(message: TextMessage): Promise<TextReply> {
		const conversation = this.conversationOf(message);
		const before = conversation.seen.get(message.message_id);
		if (before !== undefined) return before;
		const run = conversation.tail.then(() =>
			this.process(conversation, message),
		);
		conversation.seen.set(message.message_id, run);
		// A failed message may be sent again; an answered one is answered once.
		conversation.tail = run.catch(() => {
			conversation.seen.delete(message.message_id);
		});
		if (conversation.seen.size > MAX_SEEN) {
			const [oldest] = conversation.seen.keys();
			if (oldest !== undefined) conversation.seen.delete(oldest);
		}
		return run;
	}

	/**
	 * D-165: the owner's open requests for a live conversation, carried out now (a web chat polls
	 * for them). A conversation that is not live, or whose turn is running, answers nothing; a
	 * conversation is never started by this.
	 */
	updates(
		channel: "web_chat",
		conversation_id: string,
	): Promise<{ turn_id: string | null; replies: string[]; ended: boolean }> {
		const nothing = { turn_id: null, replies: [], ended: false };
		const conversation = this.byKey.get(`${channel}\u0000${conversation_id}`);
		if (conversation === undefined) return Promise.resolve(nothing);
		const run = conversation.tail.then(async () => {
			const session = conversation.session;
			if (session === undefined) return nothing;
			if (!this.isLive(conversation)) {
				// Review D2: the call ended without this chat hearing (the idle sweep, the office):
				// the visitor's tab is told once, then the next message starts afresh.
				conversation.session = undefined;
				return { turn_id: null, replies: [], ended: true };
			}
			const calls = this.deps.calls();
			const actions: CallAction[] = [];
			let replies: string[];
			try {
				// FL-330: the call can end between the isLive check and the turn (or during it); the
				// visitor is told the chat ended, not that the service is down.
				const events = calls.ownerTurn(session.call_id);
				if (events === undefined) return nothing;
				replies = await this.collect(session, events, actions);
			} catch (e) {
				if (e instanceof BrainHttpError && e.status === 404) {
					if (conversation.session === session)
						conversation.session = undefined;
					return { turn_id: null, replies: [], ended: true };
				}
				throw e;
			}
			const ended = actions.some(
				(a) => a.kind === "hangup" || a.kind === "voicemail",
			);
			if (ended) {
				conversation.session = undefined;
				await calls.end(session.call_id, "assistant_hangup");
			}
			return {
				turn_id: replies.length > 0 ? session.last_turn : null,
				replies,
				ended,
			};
		});
		conversation.tail = run.catch(() => undefined);
		return run;
	}

	/**
	 * D-189 (FL-261): start-up. Every open web chat the database says the owner holds gets its
	 * session back, held, under its own call id; the conversation id is the part of the call's
	 * provider id before the `#` (see `identity`). A hold silent for longer than the hold limit,
	 * or an older open call of a conversation already taken up, is closed instead (its row is
	 * ended, so the owner's view no longer shows it as his). Returns how many were taken up. One
	 * chat failing does not stop the others.
	 */
	async restoreHeld(): Promise<number> {
		const { services, logger } = this.deps;
		const calls = this.deps.calls();
		const now = services.clock.now().getTime();
		const cap = Math.max(1, Math.floor(calls.maxActiveCalls / 2));
		let restored = 0;
		for (const chat of await heldWebChats(services)) {
			const cut = chat.provider_call_id.lastIndexOf("#");
			if (cut <= 0) continue;
			const key = `web_chat\u0000${chat.provider_call_id.slice(0, cut)}`;
			try {
				const last = chat.last_activity.getTime();
				// FL-416: a hold past its limit, or over the cap at the restart, ends as a limit (the
				// enum has no reason of its own for it; a dedicated one needs a migration).
				const lapsed = restored >= cap || now - last >= calls.heldIdleSessionMs;
				const taken =
					!this.byKey.has(key) &&
					!lapsed &&
					(await calls.resume({
						provider: chat.provider,
						provider_call_id: chat.provider_call_id,
						from_e164: null,
						call_id: chat.call_id,
						last_activity_ms: last,
					}));
				if (!taken) {
					// Already live here (nothing to do), or not taken up: its row is closed.
					if (!calls.isLive(chat.call_id))
						await endWithoutSession(
							services,
							chat.call_id,
							lapsed && !this.byKey.has(key)
								? "limit_reached"
								: "provider_failure",
						);
					continue;
				}
				// FL-417: the repeat-message guard starts empty. The transport's message_id is not
				// stored with the call's turns, so it cannot be rebuilt from them; a message sent again
				// across the restart is taken as new (the owner holds the chat, so no model answers it).
				this.byKey.set(key, {
					from_e164: null,
					tail: Promise.resolve(),
					seen: new Map(),
					session: {
						call_id: chat.call_id,
						sent: [],
						last_turn: null,
						awaits_digits: false,
					},
				});
				restored++;
			} catch (error) {
				logger?.warn(
					{
						call_id: chat.call_id,
						event: "held_chat_not_restored",
						error_class:
							error instanceof Error ? error.constructor.name : typeof error,
					},
					"a held web chat could not be taken up after the restart",
				);
			}
		}
		return restored;
	}

	private conversationOf(message: TextMessage): Conversation {
		const key = `${message.channel}\u0000${message.conversation_id}`;
		const known = this.byKey.get(key);
		if (known !== undefined) {
			// A conversation's identity never changes under it.
			if (known.from_e164 !== message.from_e164)
				throw new BrainHttpError(409, "conversation_number_mismatch");
			return known;
		}
		const created: Conversation = {
			from_e164: message.from_e164,
			tail: Promise.resolve(),
			seen: new Map(),
			session: undefined,
		};
		this.byKey.set(key, created);
		if (this.byKey.size > MAX_CONVERSATIONS)
			for (const [old, conversation] of this.byKey)
				if (old !== key && !this.isLive(conversation)) {
					this.byKey.delete(old);
					break;
				}
		return created;
	}

	private isLive(conversation: Conversation): boolean {
		const id = conversation.session?.call_id;
		return id !== undefined && this.deps.calls().isLive(id);
	}

	private async process(
		conversation: Conversation,
		message: TextMessage,
	): Promise<TextReply> {
		const kind = classifyInbound(message.text);
		if (kind === "stop") return this.stop(conversation, message);
		const opted_out = await this.optedOut(message);
		if (opted_out === true)
			return START_WORD.test(message.text)
				? this.restart(message)
				: this.keepQuietly(message);
		if (kind === "help")
			return {
				...fixed(conversation.session?.call_id ?? null, TEXT_LINES.help),
				turn_id: conversation.session?.last_turn ?? null,
			};
		const reply = await this.talk(conversation, message);
		// Unreadable opt-outs: nothing automated is sent but the safety script; the words are kept.
		if (opted_out === "unknown" && !this.isDangerous(message.text))
			return { ...reply, replies: [], turn_id: null };
		if (kind === "stop_uncertain" && message.channel === "sms")
			reply.replies.push(TEXT_LINES.how_to_stop);
		return reply;
	}

	private isDangerous(text: string): boolean {
		return screenForEmergency(text, this.deps.lexicon).is_emergency;
	}

	private async optedOut(message: TextMessage): Promise<boolean | "unknown"> {
		if (message.from_e164 === null) return false;
		try {
			return await hasTextOptOut(this.deps.services, message.from_e164);
		} catch {
			this.deps.logger?.warn(
				{ event: "text_opt_out_unreadable" },
				"text opt-out could not be read; automated reply withheld",
			);
			return "unknown";
		}
	}

	/** A row of its own for a message no session takes; closed by the caller of this. */
	private async bareRow(message: TextMessage): Promise<string> {
		const { services } = this.deps;
		const { call } = await startCall(services, {
			...this.identity(message),
			is_simulated: false,
		});
		return call.id;
	}

	private identity(message: TextMessage) {
		return {
			provider: message.channel === "web_chat" ? WEB_CHAT_PROVIDER : "text_sms",
			provider_call_id: `${message.conversation_id}#${this.deps.services.ids.uuid()}`,
			from_e164: message.from_e164,
			to_e164: null,
		};
	}

	private async stop(
		conversation: Conversation,
		message: TextMessage,
	): Promise<TextReply> {
		const { services } = this.deps;
		const live = this.isLive(conversation)
			? conversation.session?.call_id
			: undefined;
		const sms = message.channel === "sms";
		// The opt-out first: a later failure here never leaves it unrecorded.
		let call_id = live ?? null;
		if (sms) {
			call_id = live ?? (await this.bareRow(message));
			await appendTurn(services, call_id, {
				role: "caller",
				kind: "speech",
				text: message.text,
			});
			await recordTextConsent(services, call_id, "declined");
		}
		conversation.session = undefined;
		if (live !== undefined) await this.deps.calls().end(live, "caller_hangup");
		else if (call_id !== null)
			await endCall(services, call_id, "caller_hangup");
		return {
			...fixed(call_id, sms ? TEXT_LINES.stopped : TEXT_LINES.chat_closed),
			ended: true,
			stopped: true,
		};
	}

	private async restart(message: TextMessage): Promise<TextReply> {
		const { services } = this.deps;
		const call_id = await this.bareRow(message);
		await recordTextConsent(services, call_id, "given");
		await endCall(services, call_id, "assistant_hangup");
		return fixed(call_id, TEXT_LINES.started);
	}

	/** After a STOP: nothing is sent, the words reach the team, an emergency is urgent. */
	private async keepQuietly(message: TextMessage): Promise<TextReply> {
		const { services } = this.deps;
		const call_id = await this.bareRow(message);
		const turn = await appendTurn(services, call_id, {
			role: "caller",
			kind: "speech",
			text: message.text,
		});
		if (this.isDangerous(message.text))
			await raiseUrgent(services, call_id, {
				body: "A text from a number that opted out of automated texts mentions danger. It was not answered.",
			});
		await upsertTaskForCall(services, call_id, {
			kind: "follow_up",
			title: "Text from a number that opted out",
			body: `No automated reply was sent. They wrote: ${turn.text.slice(0, MAX_STOPPED_TASK_CHARS)}`,
		});
		await endCall(services, call_id, "assistant_hangup");
		return { ...silent(call_id), stopped: true };
	}

	private async talk(
		conversation: Conversation,
		message: TextMessage,
	): Promise<TextReply> {
		if (!this.isLive(conversation)) conversation.session = undefined;
		const replies: string[] = [];
		const actions: CallAction[] = [];
		let session = conversation.session;
		if (session === undefined) {
			session = await this.start(message);
			conversation.session = session;
			for (const turn of session.sent) replies.push(turn.text);
		} else if (
			session.last_turn !== null &&
			message.in_reply_to === session.last_turn
		)
			await this.reportDelivered(session);
		const calls = this.deps.calls();
		const digits = message.text.replace(/\D/gu, "");
		const typed =
			session.awaits_digits && DIGITS.test(message.text) && digits.length > 0;
		const begun = calls.beginInput(
			session.call_id,
			typed
				? { kind: "dtmf", digits: digits.slice(0, 32) }
				: { kind: "speech", text: message.text },
		);
		replies.push(...(await this.collect(session, begun.events, actions)));
		if (actions.some((a) => a.kind === "transfer")) {
			const events = calls.transferResult(session.call_id, "failed");
			replies.push(...(await this.collect(session, events, actions)));
		}
		session.awaits_digits = actions.some((a) => a.kind === "collect_dtmf");
		const ended = actions.some(
			(a) => a.kind === "hangup" || a.kind === "voicemail",
		);
		if (ended) {
			conversation.session = undefined;
			await calls.end(session.call_id, "assistant_hangup");
		}
		return {
			call_id: session.call_id,
			turn_id: session.last_turn,
			replies,
			ended,
			stopped: false,
		};
	}

	/** A new session; texts take at most half of the live-call slots, so phones stay answered. */
	private async start(message: TextMessage): Promise<TextSession> {
		const calls = this.deps.calls();
		let active = 0;
		for (const conversation of this.byKey.values())
			if (this.isLive(conversation)) active++;
		if (active >= Math.max(1, Math.floor(calls.maxActiveCalls / 2)))
			throw new BrainHttpError(429, "too_many_calls");
		const started = await calls.start({
			...this.identity(message),
			channel: "text",
		});
		const session: TextSession = {
			call_id: started.call_id,
			sent: [],
			last_turn: null,
			awaits_digits: false,
		};
		if (!started.resumed) await this.collect(session, started.events, []);
		return session;
	}

	private async reportDelivered(session: TextSession): Promise<void> {
		for (const turn of session.sent)
			await this.deps.calls().noteSpoken(session.call_id, turn.turn_id, {
				text: turn.text,
				was_interrupted: false,
			});
		session.sent = [];
	}

	private async collect(
		session: TextSession,
		events: AsyncIterable<OutputEvent>,
		actions: CallAction[],
	): Promise<string[]> {
		const said: string[] = [];
		for await (const event of events) {
			if (event.type === "say") said.push(event.text);
			else if (event.type === "action") actions.push(event.action);
			else if (said.length > 0) {
				session.sent.push({ turn_id: event.turn_id, text: said.join(" ") });
				session.last_turn = event.turn_id;
			}
		}
		return said.length === 0 ? [] : [said.join(" ")];
	}
}

const silent = (call_id: string | null): TextReply => ({
	call_id,
	turn_id: null,
	replies: [],
	ended: false,
	stopped: false,
});
const fixed = (call_id: string | null, line: string): TextReply => ({
	...silent(call_id),
	replies: [line],
});
