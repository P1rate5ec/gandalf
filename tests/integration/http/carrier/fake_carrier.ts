import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { parseForm } from "../../../../src/adapters/carrier/twilio/form.js";
import { twilioProtocol } from "../../../../src/adapters/carrier/twilio/protocol.js";
import { signatureOf } from "../../../../src/adapters/carrier/twilio/signature.js";
import { ManualClock } from "../../../../src/adapters/clock/manual.js";
import { RandomIdGenerator } from "../../../../src/adapters/ids/random.js";
import type { SpoolRecord } from "../../../../src/adapters/spool/port.js";
import {
	buildCarrierApp,
	type CarrierAppDeps,
} from "../../../../src/http/carrier/app.js";
import type {
	BrainEvent,
	BrainPort,
	BrainTextMessage,
	BrainTextReply,
	CallInput,
	SpokenReport,
} from "../../../../src/http/carrier/brain.js";
import { BrainError } from "../../../../src/http/carrier/brain.js";
import type { CarrierSettings } from "../../../../src/http/carrier/settings.js";
import type { ReplyRequest } from "../../../../src/http/carrier/texts.js";
import { until } from "../../../support/until.js";

/** The phone company, on this machine: it signs as the real one does and runs no network call. */
export const KEY = randomBytes(16).toString("hex");
export const ACCOUNT = `AC${"0".repeat(32)}`;
export const LINE = "+14165550100";
export const WHATSAPP_LINE = "+14165550101";
export const CALLER = "+14165550147";
export const OFFICE = "+14165550111";
export const PUBLIC = "https://phone.example.test";
export const CALL_ID = "00000000-0000-4000-8000-0000000000aa";

export const SETTINGS: CarrierSettings = {
	public_url: PUBLIC,
	account_id: ACCOUNT,
	phone_number: LINE,
	whatsapp_number: WHATSAPP_LINE,
	voice: true,
	texts: true,
	voicemail: false,
	language: "en-CA",
	transfer_number: OFFICE,
	max_calls: 4,
	silence_ms: 60_000,
};

/** A brain the test scripts: each call answers with the next list of events. */
export class FakeBrain implements BrainPort {
	up = true;
	readonly log: unknown[][] = [];
	readonly turns: (BrainEvent[] | Error | (() => AsyncIterable<BrainEvent>))[] =
		[];
	textReply: BrainTextReply | Error = {
		call_id: CALL_ID,
		turn_id: "t1",
		replies: ["Hello."],
		ended: false,
		stopped: false,
	};
	resumed = false;

	private async *next(): AsyncGenerator<BrainEvent> {
		const turn = this.turns.shift() ?? [];
		if (turn instanceof Error) throw turn;
		if (typeof turn === "function") yield* turn();
		else yield* turn;
	}
	async ready() {
		return this.up;
	}
	async start(params: Parameters<BrainPort["start"]>[0]) {
		this.log.push(["start", params]);
		if (!this.up) throw new BrainError("unreachable", "no_answer");
		return { call_id: CALL_ID, resumed: this.resumed, events: this.next() };
	}
	async input(id: string, input: CallInput, spoken?: SpokenReport) {
		this.log.push(["input", input, spoken]);
		if (!this.up) throw new BrainError("unreachable", "no_answer");
		const first = this.turns[0];
		if (first instanceof Error) {
			this.turns.shift();
			throw first;
		}
		void id;
		return this.next();
	}
	async spoken(_id: string, report: SpokenReport) {
		this.log.push(["spoken", report]);
	}
	async transferResult(_id: string, result: "connected" | "failed") {
		this.log.push(["transfer", result]);
		return this.next();
	}
	async end(_id: string, reason: string) {
		this.log.push(["end", reason]);
	}
	async text(message: BrainTextMessage) {
		this.log.push(["text", message]);
		if (this.textReply instanceof Error) throw this.textReply;
		return this.textReply;
	}
	of(kind: string): unknown[][] {
		return this.log.filter((entry) => entry[0] === kind);
	}
}

export const say = (text: string, turn_id = "t1"): BrainEvent => ({
	type: "say",
	turn_id,
	text,
});
export const end = (turn_id = "t1"): BrainEvent => ({
	type: "turn_end",
	turn_id,
});

/** Timers the test moves: the only clock the server has. */
export class ManualTimer {
	private at = 0;
	private jobs: { due: number; run: () => void }[] = [];
	now = () => this.at;
	set = (ms: number, run: () => void) => {
		const job = { due: this.at + ms, run };
		this.jobs.push(job);
		return job;
	};
	clear = (handle: unknown) => {
		this.jobs = this.jobs.filter((job) => job !== handle);
	};
	/** Runs what falls due in the next `ms`, in order. */
	async advance(ms: number): Promise<void> {
		const until = this.at + ms;
		for (;;) {
			const next = this.jobs
				.filter((job) => job.due <= until)
				.sort((a, b) => a.due - b.due)[0];
			if (next === undefined) break;
			this.clear(next);
			this.at = Math.max(this.at, next.due);
			next.run();
			await new Promise((done) => setImmediate(done));
		}
		this.at = until;
		await new Promise((done) => setImmediate(done));
	}
}

export async function startCarrier(
	options: {
		settings?: Partial<CarrierSettings>;
		brain?: BrainPort;
		deps?: Partial<CarrierAppDeps>;
	} = {},
) {
	const spooled: SpoolRecord[] = [];
	const logged: { event: string; fields: unknown }[] = [];
	const recorded: unknown[] = [];
	const replies: ReplyRequest[] = [];
	const statuses: unknown[] = [];
	const timer = new ManualTimer();
	const brain = new FakeBrain();
	const known = new Set<string>();
	const app = buildCarrierApp({
		settings: { ...SETTINGS, ...options.settings },
		protocol: twilioProtocol({ auth_token: KEY }),
		brain: options.brain ?? brain,
		timer,
		ticket: () => randomBytes(16).toString("base64url"),
		parse_form: parseForm,
		clock: new ManualClock(new Date("2030-01-07T15:00:00.000Z")),
		ids: new RandomIdGenerator(),
		spool: {
			append: async (record: SpoolRecord) => {
				spooled.push(record);
			},
			readPending: async () => ({ records: [], corrupt_lines: [] }),
			markReplayed: async () => undefined,
		},
		log: (event, fields) => logged.push({ event, fields }),
		record: async (message) => {
			const duplicate = known.has(message.id);
			known.add(message.id);
			recorded.push(message);
			return { duplicate };
		},
		reply: async (request) => {
			replies.push(request);
			return `d-${request.key}`;
		},
		delivered: async () => true,
		delivery_status: {
			update: async (status) => {
				statuses.push(status);
			},
		},
		...options.deps,
	});
	await app.listen({ host: "127.0.0.1", port: 0 });
	const { port } = app.server.address() as AddressInfo;

	/** A POST as the carrier sends it; `signature` replaces the true one. */
	const post = async (
		path: string,
		fields: Record<string, string>,
		signature?: string | null,
	) => {
		const all = { AccountSid: ACCOUNT, ...fields };
		const params = new Map(Object.entries(all).map(([k, v]) => [k, [v]]));
		const signed = signatureOf(KEY, `${PUBLIC}${path}`, params);
		const res = await fetch(`http://127.0.0.1:${port}${path}`, {
			method: "POST",
			headers: {
				"content-type": "application/x-www-form-urlencoded",
				...(signature === null
					? {}
					: { "x-twilio-signature": signature ?? signed }),
			},
			body: new URLSearchParams(all).toString(),
		});
		return { status: res.status, body: await res.text() };
	};
	const ring = (sid = "CA1", from = CALLER, to = LINE) =>
		post("/twilio/voice", { CallSid: sid, From: from, To: to });
	const ticketIn = (doc: string) =>
		/name="ticket" value="([^"]+)"/.exec(doc)?.[1] ?? "";

	/** The relay's socket as the carrier opens it. */
	const relay = async (
		o: {
			sid?: string;
			ticket?: string;
			account?: string;
			signature?: string | null;
			setup?: boolean;
		} = {},
	) => {
		const sign = signatureOf(
			KEY,
			`${PUBLIC.replace("https", "wss")}/twilio/relay`,
			new Map(),
		);
		const ws = new WebSocket(`ws://127.0.0.1:${port}/twilio/relay`, {
			headers:
				o.signature === null
					? {}
					: { "x-twilio-signature": o.signature ?? sign },
		} as unknown as string[]);
		const got: {
			type: string;
			token?: string;
			last?: boolean;
			handoffData?: string;
		}[] = [];
		const state = {
			open: false,
			failed: false,
			code: undefined as number | undefined,
		};
		ws.addEventListener("message", (e) => got.push(JSON.parse(String(e.data))));
		ws.addEventListener("open", () => {
			state.open = true;
		});
		ws.addEventListener("error", () => {
			state.failed = true;
		});
		ws.addEventListener("close", (e) => {
			state.code = e.code;
		});
		await until(() => state.open || state.failed || state.code !== undefined);
		const send = (value: unknown) =>
			ws.send(typeof value === "string" ? value : JSON.stringify(value));
		if (o.setup !== false && state.open)
			send({
				type: "setup",
				sessionId: "VX1",
				accountSid: o.account ?? ACCOUNT,
				callSid: o.sid ?? "CA1",
				from: CALLER,
				to: LINE,
				customParameters: { ticket: o.ticket ?? "" },
			});
		return {
			ws,
			got,
			state,
			send,
			prompt: (text: string, last = true) =>
				send({ type: "prompt", voicePrompt: text, lang: "en-CA", last }),
			interrupt: (heard: string) =>
				send({
					type: "interrupt",
					utteranceUntilInterrupt: heard,
					durationUntilInterruptMs: 1,
				}),
			key: (digit: string) => send({ type: "dtmf", digit }),
			spoken: () =>
				got
					.filter((m) => m.type === "text")
					.map((m) => m.token)
					.join("")
					.trim(),
			finished: () =>
				got.filter((m) => m.type === "text" && m.last === true).length,
		};
	};
	/** Rings, and opens the relay with the ticket it was given. */
	const call = async (sid = "CA1") => {
		const answer = await ring(sid);
		const socket = await relay({ sid, ticket: ticketIn(answer.body) });
		return { answer, socket };
	};
	return {
		app,
		port,
		brain,
		timer,
		post,
		ring,
		relay,
		call,
		ticketIn,
		spooled,
		logged,
		recorded,
		replies,
		statuses,
		logs: (event: string) => logged.filter((l) => l.event === event),
		close: () => app.close(),
	};
}
export type Carrier = Awaited<ReturnType<typeof startCarrier>>;
