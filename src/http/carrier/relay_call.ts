import type {
	CarrierProtocol,
	RelayInbound,
} from "../../adapters/carrier/port.js";
import {
	type BrainAction,
	BrainError,
	type BrainEvent,
	type BrainPort,
	type CallInput,
	type EndReason,
	type SpokenReport,
} from "./brain.js";
import { heardPrefix, playingMs, reportOf, type Turn } from "./heard.js";
import { Keypad, type RelayTimer } from "./keypad.js";

/**
 * One call over the carrier's speech relay: the caller's words go to the brain, the brain's words
 * go back, one turn at a time.
 *
 * - A turn's stream is always read to its end, whatever the caller does meanwhile.
 * - What was heard of a turn rides in the next input (`spoken`), and is sent on its own before
 *   the call is ended. An interrupted turn is reported as the prefix the carrier names; one the
 *   caller answered sooner than any voice could have said it is reported as not heard.
 * - The caller's inputs queue behind the running turn, in order.
 * - Nothing is spoken that the brain did not emit.
 */

export type Handoff = "transfer" | "hangup" | "voicemail" | "brain_down";

export interface RelayCallDeps {
	readonly protocol: CarrierProtocol;
	readonly brain: BrainPort;
	readonly timer: RelayTimer;
	readonly transfer_number: string | undefined;
	readonly silence_ms: number;
	/** Text to the socket. */
	send(text: string): void;
	/** The relay session is ending here and the call goes on as `reason` says. */
	handoff(reason: Handoff): void;
	/** The brain can no longer answer: whoever this is must not be lost. */
	lost(reason: string): void;
	/** The socket is gone. */
	gone?(): void;
	log(event: string, fields?: Record<string, unknown>): void;
}

export interface SaidTurn {
	readonly role: "caller" | "assistant";
	readonly text: string;
	/**
	 * The keys of a keypad entry ("" for a silence), in memory only: the card screen reads them
	 * before anything is written, and no record or log holds them (`text` says how many).
	 */
	readonly keys?: string;
}

interface Queued {
	readonly input: CallInput;
	readonly at: number;
}

const MAX_SPEECH_CHARS = 2000;
const MAX_QUEUED = 20;
const MAX_HOLD_MS = 20_000;
const BUSY_RETRY_MS = 250;
const BUSY_TRIES = 8;
const MAX_KEPT_TURNS = 200;
const END_REPORT_MS = 2_000;

export class RelayCall {
	call_id: string | undefined;
	/** The words of the call as this server saw them, for the spool if the brain is lost. */
	readonly said: SaidTurn[] = [];
	private readonly queue: Queued[] = [];
	private running = false;
	private over = false;
	private handing: Handoff | undefined;
	private turn: Turn | undefined;
	private reported: string | null = null;
	private readonly keypad: Keypad;
	private silenceTimer: unknown;
	private holdTimer: unknown;
	private ended = false;

	constructor(private readonly deps: RelayCallDeps) {
		this.keypad = new Keypad(deps.timer, (digits) =>
			this.push({ kind: "dtmf", digits }),
		);
	}

	/** Starts the call at the brain, or goes on with it (a transfer that was not taken up). */
	open(first: () => Promise<AsyncIterable<BrainEvent>>): void {
		void this.take(first);
	}

	receive(message: RelayInbound): void {
		if (this.over || this.handing !== undefined) return;
		switch (message.type) {
			case "prompt":
				this.clearSilence();
				if (message.last) this.speech(message.text);
				else this.restartSilence();
				break;
			case "interrupt":
				this.clearSilence();
				this.interrupted(message.heard);
				this.restartSilence();
				break;
			case "dtmf":
				this.clearSilence();
				this.keypad.press(message.digit);
				break;
			case "error":
				this.deps.log("relay_error");
				break;
			default:
				break;
		}
	}

	/** The socket is gone. Reports what was heard, then ends the call unless it goes on. */
	async closed(code: number | null): Promise<void> {
		this.deps.gone?.();
		if (this.over) return;
		this.stop();
		if (this.handing === "transfer") return;
		const clean =
			code === null || code === 1000 || code === 1001 || code === 1005;
		await this.endBrain(
			this.handing === "hangup"
				? "assistant_hangup"
				: this.handing === "voicemail"
					? "voicemail"
					: clean && this.handing === undefined
						? "caller_hangup"
						: "provider_failure",
		);
	}

	/** Once: the last report, then the end. A brain that does not answer is not waited for. */
	async endBrain(reason: EndReason): Promise<void> {
		const { call_id } = this;
		if (call_id === undefined || this.ended) return;
		this.ended = true;
		await this.reportLast();
		try {
			await this.deps.brain.end(call_id, reason);
		} catch {
			this.deps.log("brain_end_failed", { call_id });
		}
	}

	/** Sends the report of the last turn on its own, waiting a bounded time for the brain. */
	async reportLast(): Promise<void> {
		const { call_id } = this;
		const report = this.reportAt(this.deps.timer.now());
		if (call_id === undefined || report === undefined) return;
		this.reported = report.turn_id;
		const sent = this.deps.brain
			.spoken(call_id, report)
			.catch(() => this.deps.log("last_report_failed"));
		await Promise.race([sent, this.wait(END_REPORT_MS)]);
	}

	private wait(ms: number): Promise<void> {
		return new Promise((done) => this.deps.timer.set(ms, done));
	}

	private stop(): void {
		this.over = true;
		this.clearSilence();
		this.keypad.clear();
		this.deps.timer.clear(this.holdTimer);
	}

	// ---- what the caller does -------------------------------------------------------------

	private speech(text: string): void {
		const words = text.trim().slice(0, MAX_SPEECH_CHARS);
		if (words === "") {
			this.restartSilence();
			return;
		}
		this.keypad.flush();
		this.push({ kind: "speech", text: words });
	}

	private interrupted(heard: string): void {
		const turn = this.turn;
		if (turn === undefined || turn.heard !== null || turn.text === "") return;
		turn.heard = heardPrefix(turn.text, heard);
	}

	private push(input: CallInput): void {
		if (this.over) return;
		if (this.queue.length >= MAX_QUEUED) {
			this.deps.log("input_queue_full");
			return;
		}
		this.keep({
			role: "caller",
			text:
				input.kind === "speech"
					? input.text
					: input.kind === "dtmf"
						? `[keypad: ${input.digits.length} keys]`
						: "[silence]",
			...(input.kind === "speech"
				? {}
				: { keys: input.kind === "dtmf" ? input.digits : "" }),
		});
		this.queue.push({ input, at: this.deps.timer.now() });
		void this.drain();
	}

	// ---- turns ----------------------------------------------------------------------------

	private async drain(): Promise<void> {
		while (!this.running && !this.over && this.handing === undefined) {
			const next = this.queue.shift();
			const { call_id } = this;
			if (next === undefined || call_id === undefined) return;
			const spoken = this.reportAt(next.at);
			if (spoken !== undefined) this.reported = spoken.turn_id;
			await this.take(() => this.ask(call_id, next.input, spoken));
		}
	}

	/** One input; a brain still busy with the last turn is asked again a few times. */
	private async ask(
		call_id: string,
		input: CallInput,
		spoken: SpokenReport | undefined,
	): Promise<AsyncIterable<BrainEvent>> {
		for (let tries = 1; ; tries++) {
			try {
				return await this.deps.brain.input(call_id, input, spoken);
			} catch (error) {
				const busy = error instanceof BrainError && error.kind === "busy";
				if (!busy || tries >= BUSY_TRIES) throw error;
				await this.wait(BUSY_RETRY_MS);
			}
		}
	}

	/** Plays one turn from its first event to its last. */
	private async take(
		begin: () => Promise<AsyncIterable<BrainEvent>>,
	): Promise<void> {
		this.running = true;
		this.clearSilence();
		const actions: BrainAction[] = [];
		try {
			const events = await begin();
			const turn: Turn = {
				id: null,
				text: "",
				completed_at: null,
				last_sent_at: this.deps.timer.now(),
				heard: null,
			};
			let begun = false;
			for await (const event of events) {
				if (event.type === "error")
					throw new BrainError("refused", "error_line");
				if (event.type === "action") actions.push(event.action);
				if (event.type === "turn_end" && turn.id === null)
					turn.id = event.turn_id;
				if (event.type !== "say") continue;
				if (!begun) {
					begun = true;
					this.turn = turn;
				}
				turn.id = event.turn_id;
				turn.text =
					turn.text === "" ? event.text : `${turn.text} ${event.text}`;
				// After the caller broke in, the rest of the turn is read but not spoken.
				if (turn.heard === null && !this.over) {
					this.deps.send(this.deps.protocol.sayToken(`${event.text} `, false));
					turn.last_sent_at = this.deps.timer.now();
				}
			}
			turn.completed_at = this.deps.timer.now();
			if (begun) {
				this.keep({ role: "assistant", text: turn.text });
				if (turn.heard === null && !this.over)
					this.deps.send(this.deps.protocol.sayToken("", true));
			}
		} catch (error) {
			this.running = false;
			this.failed(error);
			return;
		}
		this.running = false;
		if (this.over) return;
		this.act(actions);
		void this.drain();
		this.restartSilence();
	}

	private act(actions: readonly BrainAction[]): void {
		this.keypad.collecting = null;
		for (const action of actions) {
			if (action.kind === "collect_dtmf")
				this.keypad.collecting = action.max_digits;
			else if (action.kind === "hangup") this.handOff("hangup");
			else if (action.kind === "voicemail") this.handOff("voicemail");
			else this.transfer(action.target_e164);
			if (this.handing !== undefined) return;
		}
	}

	/** Only to the number this server was configured with; anything else is a failed transfer. */
	private transfer(target: string): void {
		const { call_id } = this;
		if (
			this.deps.transfer_number !== undefined &&
			target === this.deps.transfer_number
		) {
			this.handOff("transfer");
			return;
		}
		this.deps.log("transfer_refused", {
			configured: this.deps.transfer_number !== undefined,
		});
		if (call_id !== undefined)
			void this.take(() => this.deps.brain.transferResult(call_id, "failed"));
	}

	/** Waits until what was just said has been played, then ends the relay session. */
	private handOff(reason: Handoff): void {
		if (this.handing !== undefined || this.over) return;
		this.handing = reason;
		this.clearSilence();
		const { turn } = this;
		const played = Math.min(
			playingMs(turn, this.deps.timer.now()),
			MAX_HOLD_MS,
		);
		this.holdTimer = this.deps.timer.set(played, () => {
			if (this.over) return;
			this.deps.handoff(reason);
			this.deps.send(this.deps.protocol.endSession(reason));
		});
	}

	private failed(error: unknown): void {
		const ended = error instanceof BrainError && error.kind === "ended";
		this.deps.log("brain_failed", {
			kind: error instanceof BrainError ? error.kind : "internal",
			...(error instanceof BrainError ? { detail: error.detail } : {}),
		});
		if (this.over) {
			if (!ended) this.deps.lost("brain_failed_after_hangup");
			return;
		}
		if (ended) {
			this.ended = true;
			this.handOff("hangup");
			return;
		}
		this.deps.lost("brain_unreachable");
		this.handing = "brain_down";
		this.deps.handoff("brain_down");
		this.deps.send(this.deps.protocol.endSession("brain_down"));
	}

	/** What to report of the last turn for an input that arrived at `at`; once per turn. */
	private reportAt(at: number): SpokenReport | undefined {
		const report = reportOf(this.turn, at);
		return report?.turn_id === this.reported ? undefined : report;
	}

	private keep(turn: SaidTurn): void {
		if (this.said.length < MAX_KEPT_TURNS) this.said.push(turn);
	}

	// ---- silence --------------------------------------------------------------------------

	private clearSilence(): void {
		this.deps.timer.clear(this.silenceTimer);
		this.silenceTimer = undefined;
	}

	private restartSilence(): void {
		this.clearSilence();
		if (
			this.over ||
			this.running ||
			this.handing !== undefined ||
			this.queue.length > 0
		)
			return;
		const { turn } = this;
		const playing = playingMs(turn, this.deps.timer.now());
		this.silenceTimer = this.deps.timer.set(
			playing + this.deps.silence_ms,
			() => this.push({ kind: "silence" }),
		);
	}
}
