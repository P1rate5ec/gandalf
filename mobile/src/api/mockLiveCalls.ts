// The pretend computer's live calls (EXPO_PUBLIC_GANDALF_MOCK=1). Fictional people; a simulated call
// and a simulated web chat. Each time a call is read, a waiting request is carried out, as the
// receptionist would at the call's next turn. Nothing is sent anywhere.

import { ApiError } from "./client";
import type { LiveAsked, LiveCallSummary, LiveCallView, LiveRequest, LiveTurn, TextBackSending, TextBackView } from "./livecalls";
import { LIVE_LINE_MAX } from "./livecalls";

function refuse(status: number, code: string, message: string): never {
	throw new ApiError("server", code, message, status);
}

const WORDS = {
	not_found: "There is no such call.",
	not_live: "That call or chat has ended, or is already wrapping up.",
	not_chat: "Only a web chat can be taken over; on a call, send a line or say you'll call back.",
	no_number: "There is no number to call back on. Send a line instead.",
	already_asked: "That was already asked.",
	not_held: "You are not holding this chat.",
	empty: "Write something to send.",
	too_long: `A line can be at most ${LIVE_LINE_MAX} characters.`,
	unconfirmed_figure: "The receptionist never says a price or figure the call hasn't confirmed. Send the figure in a quote instead.",
} as const;

type MockCall = {
	summary: LiveCallSummary;
	ended_at: string | null;
	intent_lines: string[];
	turns: LiveTurn[];
	requests: LiveRequest[];
	held: boolean;
};

let counter = 0;
const uid = () => `00000000-0000-4000-8000-${String(900 + ++counter).padStart(12, "0")}`;

export class MockLiveCalls {
	private readonly calls: MockCall[] = [];
	private tb: { on: boolean; sending: TextBackSending; words: { body: string; version: number } | null } = {
		on: false,
		sending: "owner_approves_each",
		words: null,
	};

	constructor(private readonly now: () => Date) {
		const at = (minAgo: number) => new Date(now().getTime() - minAgo * 60_000).toISOString();
		this.calls.push({
			summary: {
				id: uid(),
				channel: "call",
				started_at: at(3),
				last_at: at(0),
				from: "+15550100142",
				contact_id: null,
				contact: "Sam Rivera",
				urgent: false,
				simulated: true,
				intent: "Wants: gutter cleaning",
				taken_over: false,
			},
			ended_at: null,
			intent_lines: ["Wants: gutter cleaning", "Where: Maple Street"],
			turns: [
				{ seq: 1, role: "assistant", text: "Thanks for calling. How can I help?", at: at(3) },
				{ seq: 2, role: "caller", text: "Hi, my gutters are overflowing and I need them cleaned.", at: at(2) },
				{ seq: 3, role: "assistant", text: "I can take your details so someone can come out. What's the address?", at: at(1) },
			],
			requests: [],
			held: false,
		});
		this.calls.push({
			summary: {
				id: uid(),
				channel: "web_chat",
				started_at: at(2),
				last_at: at(1),
				from: null,
				contact_id: null,
				contact: null,
				urgent: false,
				simulated: true,
				intent: "Asked about: a used table saw",
				taken_over: false,
			},
			ended_at: null,
			intent_lines: ["Asked about: a used table saw"],
			turns: [{ seq: 1, role: "caller", text: "Do you still have the table saw?", at: at(2) }],
			requests: [],
			held: false,
		});
	}

	private find(id: string): MockCall {
		const c = this.calls.find((x) => x.summary.id === id);
		if (!c) refuse(404, "not_found", WORDS.not_found);
		return c;
	}

	private turn(c: MockCall, role: LiveTurn["role"], text: string) {
		const seq = (c.turns.at(-1)?.seq ?? 0) + 1;
		const at = this.now().toISOString();
		c.turns.push({ seq, role, text, at });
		c.summary.last_at = at;
	}

	/** The receptionist's next turn: each waiting request carried out, in order. */
	private nextTurn(c: MockCall) {
		const chat = c.summary.channel !== "call";
		for (const r of c.requests) {
			if (r.state !== "waiting" || c.ended_at !== null) continue;
			r.state = "said";
			if (r.kind === "say") this.turn(c, "assistant", `${chat ? "From the team" : "I have a message from the team"}: ${r.text ?? ""}`);
			if (r.kind === "take_over") {
				c.held = true;
				this.turn(c, "assistant", "Someone from the team has joined this chat and will answer you here.");
			}
			if (r.kind === "hand_back") {
				c.held = false;
				this.turn(c, "assistant", "The automated assistant will answer you again from here.");
			}
			if (r.kind === "wrap_up") {
				this.turn(c, "assistant", "Thank you. Someone from the team is going to call you back shortly, so I'll let you go now. Goodbye.");
				c.ended_at = this.now().toISOString();
			}
		}
		for (const r of c.requests) if (r.state === "waiting" && c.ended_at !== null) r.state = "not_reached";
		c.summary.taken_over = c.held;
	}

	private holding(c: MockCall): boolean {
		let h = false;
		for (const r of c.requests) if (r.state === "said" || r.state === "waiting") h = r.kind === "take_over" ? true : r.kind === "hand_back" ? false : h;
		return h;
	}

	private view(c: MockCall, after: number): LiveCallView {
		const live = c.ended_at === null;
		const wrapUp = c.requests.some((r) => r.kind === "wrap_up");
		const chat = c.summary.channel === "web_chat";
		const holding = this.holding(c);
		const turns = c.turns.filter((t) => t.seq > after);
		return {
			...c.summary,
			live,
			ended_at: c.ended_at,
			intent_lines: c.intent_lines,
			turns,
			last_seq: Math.max(after, c.turns.at(-1)?.seq ?? 0),
			requests: c.requests,
			can: {
				callback: live && !wrapUp && c.summary.from !== null,
				say: live && !wrapUp,
				take_over: live && !wrapUp && chat && !holding,
				hand_back: live && !wrapUp && chat && holding,
			},
		};
	}

	live(): { calls: LiveCallSummary[] } {
		return { calls: this.calls.filter((c) => c.ended_at === null).map((c) => c.summary) };
	}

	one(id: string, after = 0): LiveCallView {
		const c = this.find(id);
		this.nextTurn(c);
		return this.view(c, after);
	}

	private ask(c: MockCall, kind: LiveRequest["kind"], text: string | null): LiveAsked {
		const r: LiveRequest = { id: uid(), kind, text, at: this.now().toISOString(), state: "waiting", reason: null, reason_words: null };
		c.requests.push(r);
		return { request_id: r.id, state: "waiting" };
	}

	private liveOne(id: string): MockCall {
		const c = this.find(id);
		if (c.ended_at !== null || c.requests.some((r) => r.kind === "wrap_up")) refuse(409, "not_live", WORDS.not_live);
		return c;
	}

	callback(id: string): LiveAsked {
		const c = this.liveOne(id);
		if (c.summary.from === null) refuse(409, "no_number", WORDS.no_number);
		return { ...this.ask(c, "wrap_up", null), task_id: uid() };
	}

	say(id: string, text: string): LiveAsked {
		const line = text.trim();
		if (line === "") refuse(422, "bad_words", WORDS.empty);
		if (line.length > LIVE_LINE_MAX) refuse(422, "bad_words", WORDS.too_long);
		if (/\d/.test(line) && /[$€£]|\bdollars?\b/i.test(line)) refuse(422, "bad_words", WORDS.unconfirmed_figure);
		return this.ask(this.liveOne(id), "say", line);
	}

	hold(id: string, kind: "take_over" | "hand_back"): LiveAsked {
		const c = this.liveOne(id);
		if (c.summary.channel !== "web_chat") refuse(409, "not_chat", WORDS.not_chat);
		const holding = this.holding(c);
		if (kind === "take_over" && holding) refuse(409, "already_asked", WORDS.already_asked);
		if (kind === "hand_back" && !holding) refuse(409, "not_held", WORDS.not_held);
		return this.ask(c, kind, null);
	}

	textBack(waiting: number): TextBackView {
		const blockers = [
			...(this.tb.on ? [] : [{ code: "switch_off", words: "Missed-call text-back is off." }]),
			...(this.tb.words ? [] : [{ code: "no_words", words: "No text-back words are saved yet." }]),
		];
		return {
			...this.tb,
			starter: "Hi, this is {{business_name}}. Sorry we missed your call. How can we help? Reply STOP to opt out.",
			wait_minutes: 5,
			quiet_hours: { start: "21:00", end: "08:00" },
			waiting,
			blockers,
		};
	}

	setTextBack(change: { on?: boolean; sending?: TextBackSending }) {
		if (change.on !== undefined) this.tb.on = change.on;
		if (change.sending !== undefined) this.tb.sending = change.sending;
	}

	saveWords(body: string) {
		const problems: string[] = [];
		if (!body.includes("{{business_name}}")) problems.push("Say who is texting: put {{business_name}} in the words.");
		if (!/\bSTOP\b/.test(body)) problems.push("Say how to stop the texts: put STOP in the words.");
		if (body.length > 480) problems.push("Keep it to 480 characters.");
		if (problems.length > 0) throw new ApiError("server", "bad_words", problems.join(" "), 422);
		this.tb.words = { body, version: (this.tb.words?.version ?? 0) + 1 };
	}
}
