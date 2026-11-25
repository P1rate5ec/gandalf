import type {
	CarrierProtocol,
	RelayInbound,
} from "../../adapters/carrier/port.js";
import { callerIdOrNull } from "../../services/caller_id.js";
import { sameSecret } from "../shared/constant_time.js";
import { BrainError, type BrainEvent, type BrainPort } from "./brain.js";
import { CallDocumentsFor } from "./documents.js";
import type { RelayTimer } from "./keypad.js";
import { type Handoff, RelayCall } from "./relay_call.js";
import { type CarrierSettings, keepLead, type LeadDeps } from "./settings.js";

/**
 * The calls of this process, by the carrier's call id, from the first request to the last
 * callback. What a call may do next is decided by what this map says, never by what a request
 * carries: a signature proves the sender, not that a request is new.
 */

type Phase =
	| "issued" // the relay document was handed out; its one socket is awaited
	| "talking"
	| "handed" // the relay ended here; the carrier will ask what is next
	| "dialing"
	| "over";

interface Call {
	readonly sid: string;
	readonly from: string | null;
	readonly to: string | null;
	phase: Phase;
	ticket: string;
	issued_at: number;
	/** When its socket closed, or it was handed on: the carrier's next request is due. */
	quiet_since: number | undefined;
	next: Handoff | undefined;
	relay: RelayCall | undefined;
	brain_call_id: string | undefined;
	/** Set when a transfer was not taken up: the next socket goes on with the call. */
	resuming: boolean;
	transferred: boolean;
	spooled: boolean;
	connected_once: boolean;
}

export interface VoiceDeps extends LeadDeps {
	readonly settings: CarrierSettings;
	readonly protocol: CarrierProtocol;
	readonly brain: BrainPort;
	readonly timer: RelayTimer;
	/** A new one-time socket ticket. */
	readonly ticket: () => string;
}

/** What the relay's socket is to a call. */
export interface RelaySocket {
	send(text: string): void;
}

export type Answer =
	| { readonly ok: true; readonly document: string }
	| { readonly ok: false; readonly status: number };

const document = (text: string): Answer => ({ ok: true, document: text });
const refused = (status: number): Answer => ({ ok: false, status });

const TICKET_MS = 60_000;
/** The carrier asks what is next at once; this long after the relay ended, it never will. */
const QUIET_MS = 2 * 60_000;
/** No call lasts longer: a transferred one is ended by the carrier after four hours. */
const LONGEST_MS = 5 * 60 * 60_000;
const KEEP_OVER_MS = 60 * 60_000;
const MAX_TRACKED = 2_000;
const FINAL = new Set(["completed", "busy", "failed", "no-answer", "canceled"]);

export class VoiceCalls {
	private readonly calls = new Map<string, Call>();

	private readonly documents: CallDocumentsFor;

	constructor(private readonly deps: VoiceDeps) {
		this.documents = new CallDocumentsFor(deps.settings, deps.protocol);
	}

	get active(): number {
		let count = 0;
		for (const call of this.calls.values()) if (call.phase !== "over") count++;
		return count;
	}

	get socketUrl(): string {
		return this.documents.socketUrl;
	}

	/** A call rang. */
	async answer(input: {
		sid: string;
		from: string | null;
		to: string | null;
	}): Promise<Answer> {
		const { settings, brain } = this.deps;
		this.sweep();
		const known = this.calls.get(input.sid);
		if (known !== undefined)
			// Asked twice before its socket came (the carrier's one retry): the same answer.
			return known.phase === "issued" && !known.resuming
				? document(this.documents.relay(known.ticket))
				: refused(409);
		const call = this.track(input);
		const full =
			this.active > settings.max_calls || this.calls.size > MAX_TRACKED;
		if (!full && (await brain.ready()))
			return document(this.documents.relay(call.ticket));
		call.phase = "over";
		return this.fallback(call, full ? "too_many_calls" : "brain_unreachable");
	}

	private track(input: {
		sid: string;
		from: string | null;
		to: string | null;
	}): Call {
		const call: Call = {
			sid: input.sid,
			to: input.to,
			from: callerIdOrNull(input.from),
			phase: "issued",
			ticket: this.deps.ticket(),
			issued_at: this.deps.timer.now(),
			quiet_since: undefined,
			next: undefined,
			relay: undefined,
			brain_call_id: undefined,
			resuming: false,
			transferred: false,
			spooled: false,
			connected_once: false,
		};
		this.calls.set(call.sid, call);
		return call;
	}

	/**
	 * The relay's socket says which call it is. Undefined refuses it: an unknown call, a second
	 * socket, a spent or wrong ticket, another account.
	 */
	connect(
		setup: Extract<RelayInbound, { type: "setup" }>,
		socket: RelaySocket,
	): RelayCall | undefined {
		const call = this.calls.get(setup.carrier_call_id);
		if (
			call === undefined ||
			call.phase !== "issued" ||
			setup.account_id !== this.deps.settings.account_id ||
			setup.ticket === null ||
			!sameSecret(setup.ticket, call.ticket) ||
			this.deps.timer.now() - call.issued_at > TICKET_MS
		)
			return undefined;
		call.ticket = this.deps.ticket(); // spent
		call.phase = "talking";
		call.connected_once = true;
		call.quiet_since = undefined;
		const { settings, protocol, brain, timer } = this.deps;
		const relay = new RelayCall({
			protocol,
			brain,
			timer,
			transfer_number: settings.transfer_number,
			silence_ms: settings.silence_ms,
			send: (text) => socket.send(text),
			handoff: (reason) => {
				call.next = reason;
				call.phase = "handed";
				call.quiet_since = timer.now();
			},
			gone: () => {
				if (call.relay === relay) call.quiet_since ??= timer.now();
			},
			lost: (reason) => void this.keep(call, reason),
			log: (event, fields) => this.deps.log(event, fields),
		});
		relay.said.push(...(call.relay?.said ?? []));
		relay.call_id = call.brain_call_id;
		call.relay = relay;
		relay.open(() =>
			call.resuming ? this.resume(call) : this.start(call, relay),
		);
		return relay;
	}

	private async start(
		call: Call,
		relay: RelayCall,
	): Promise<AsyncIterable<BrainEvent>> {
		const started = await this.deps.brain.start({
			provider: "twilio",
			provider_call_id: call.sid,
			from_e164: call.from,
			to_e164: call.to,
		});
		call.brain_call_id = started.call_id;
		relay.call_id = started.call_id;
		// A call the brain already knew is not this one: its id is never used twice.
		if (started.resumed) throw new BrainError("refused", "call_already_known");
		return started.events;
	}

	private resume(call: Call): Promise<AsyncIterable<BrainEvent>> {
		call.resuming = false;
		return this.deps.brain.transferResult(String(call.brain_call_id), "failed");
	}

	/** The relay session ended: what is next for the call. */
	async after(input: {
		sid: string;
		from: string | null;
		to: string | null;
		status: string | undefined;
	}): Promise<Answer> {
		const { documents } = this;
		const call = this.calls.get(input.sid);
		if (call === undefined) {
			// This process does not know the call (it restarted): its caller is still on the line.
			const lost = this.track(input);
			lost.phase = "over";
			return this.fallback(lost, "unknown_call");
		}
		if (call.phase === "over" && call.next === undefined) return refused(409);
		const next = call.next;
		call.next = undefined;
		switch (next) {
			case "transfer":
				return this.dial(call);
			case "hangup":
				call.phase = "over";
				return document(documents.hangup());
			case "voicemail":
				call.phase = "over";
				return document(this.documents.voicemail(call.from !== null));
			case "brain_down":
				call.phase = "over";
				return document(this.documents.fallback(call.from !== null));
			default: {
				if (call.phase === "dialing") return refused(409);
				// Nothing was handed over: the caller hung up, or the session broke.
				call.phase = "over";
				if (input.status !== "failed") return document(documents.hangup());
				return this.fallback(call, "relay_failed");
			}
		}
	}

	private dial(call: Call): Answer {
		const dial = this.documents.dial();
		if (dial === undefined) return refused(409);
		call.phase = "dialing";
		return document(dial);
	}

	/** The person transferred to picked up. */
	async dialAnswered(input: { parent_sid: string }): Promise<void> {
		const call = this.calls.get(input.parent_sid);
		if (call?.phase !== "dialing" || call.transferred) return;
		await this.connected(call);
	}

	private async connected(call: Call): Promise<void> {
		call.transferred = true;
		const { brain } = this.deps;
		const id = call.brain_call_id;
		if (id === undefined) return;
		await call.relay?.reportLast();
		try {
			// Nothing can be said into a connected transfer; the stream is read all the same.
			for await (const _ of await brain.transferResult(id, "connected"));
		} catch {
			this.deps.log("transfer_result_failed", { call_id: id });
		}
		await call.relay?.endBrain("transferred");
	}

	/** The transfer's outcome; one not taken up goes back to the receptionist. */
	async dialResult(input: {
		sid: string;
		status: string | undefined;
	}): Promise<Answer> {
		const { documents } = this;
		const call = this.calls.get(input.sid);
		if (call?.phase !== "dialing") return refused(409);
		const reached =
			call.transferred ||
			input.status === "completed" ||
			input.status === "answered";
		if (reached) {
			call.phase = "over";
			if (!call.transferred) await this.connected(call);
			return document(documents.hangup());
		}
		await call.relay?.reportLast();
		if (!(await this.deps.brain.ready())) {
			call.phase = "over";
			return this.fallback(call, "brain_unreachable");
		}
		call.phase = "issued";
		call.resuming = true;
		call.ticket = this.deps.ticket();
		call.issued_at = this.deps.timer.now();
		return document(this.documents.relay(call.ticket));
	}

	/** The carrier's last word on a call. */
	async finished(input: {
		sid: string;
		status: string | undefined;
	}): Promise<void> {
		if (!FINAL.has(input.status ?? "")) return;
		const call = this.calls.get(input.sid);
		if (call === undefined) return;
		call.phase = "over";
		call.next = undefined;
		// It rang here and nobody ever spoke to it: a missed call is a lead too.
		if (!call.connected_once) await this.keep(call, "never_connected");
		await call.relay?.endBrain("caller_hangup");
	}

	/** A voicemail exists at the carrier: what is kept here is its id and length only. */
	async recorded(input: {
		sid: string;
		recording_id: string;
		seconds: number;
		from: string | null;
		to: string | null;
	}): Promise<boolean> {
		const call = this.calls.get(input.sid);
		return keepLead(this.deps, {
			provider_call_id: input.sid,
			from: call?.from ?? input.from,
			to: call?.to ?? input.to,
			reason: "voicemail",
			need: `Voicemail left, ${input.seconds} seconds (recording ${input.recording_id})`,
		});
	}

	/** Ends every live call at the brain (this process is stopping). */
	async endAll(): Promise<void> {
		for (const call of this.calls.values())
			if (call.phase !== "over") {
				call.phase = "over";
				await call.relay?.closed(1011);
			}
	}

	// ---- leads ----------------------------------------------------------------------------

	private async fallback(call: Call, reason: string): Promise<Answer> {
		await this.keep(call, reason);
		return document(this.documents.fallback(call.from !== null));
	}

	private async keep(call: Call, reason: string): Promise<void> {
		if (call.spooled) return;
		call.spooled = true;
		const kept = await keepLead(this.deps, {
			provider_call_id: call.sid,
			from: call.from,
			to: call.to,
			reason,
			said: call.relay?.said ?? [],
		});
		if (!kept) call.spooled = false;
	}

	private isStuck(call: Call, now: number, age: number): boolean {
		if (age > LONGEST_MS) return true;
		if (call.phase === "issued") return age > TICKET_MS;
		return (
			(call.phase === "talking" || call.phase === "handed") &&
			call.quiet_since !== undefined &&
			now - call.quiet_since > QUIET_MS
		);
	}

	private sweep(): void {
		const now = this.deps.timer.now();
		for (const [sid, call] of this.calls) {
			const age = now - call.issued_at;
			if (call.phase === "over" && age > KEEP_OVER_MS) this.calls.delete(sid);
			else if (call.phase !== "over" && this.isStuck(call, now, age)) {
				// Its last callback never came. It holds no slot, and is nobody's lost lead.
				const waiting = call.phase === "issued";
				call.phase = "over";
				this.deps.log("call_swept", { waiting });
				if (!call.connected_once) void this.keep(call, "never_connected");
				// A transfer that is still going is not ended by this; the brain's part of it is.
				if (!waiting || call.resuming)
					void call.relay?.endBrain(
						call.transferred ? "transferred" : "provider_failure",
					);
			}
		}
	}
}
