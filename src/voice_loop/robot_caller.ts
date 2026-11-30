import { recordFirstAudio, type SpeechVoice } from "./audio_latency.js";
import { isCallLimitGreeting } from "./call_limit.js";
import {
	BrainContractError,
	BrainRefusedError,
	BrainTransportError,
} from "./errors.js";
import type { TurnKind } from "./latency_recorder.js";
import { type MidStreamReport, Reporter } from "./robot_reports.js";
import {
	type CallResult,
	CallResumed,
	type PlayOptions,
	type ReportResult,
	type RobotDeps,
	type TranscriptEntry,
} from "./robot_types.js";
import type { CallerScript, CallerStep } from "./script.js";
import type { TurnStream } from "./transport.js";
import {
	BrainStreamFailed,
	type Heard,
	type HeardTurn,
	listen,
	newHeard,
} from "./turn_listener.js";
import { type Interruption, type Utterance, utteranceOf } from "./utterance.js";
import type { CallEndReason, CallSummary } from "./wire.js";
import { emittedText } from "./word_prefix.js";

export type * from "./robot_types.js";
export { CallResumed } from "./robot_types.js";
export { BrainStreamFailed } from "./turn_listener.js";

/** With a `voice`, each turn's first line is synthesized and its time to first audio kept. */
export type RobotCallerDeps = RobotDeps & { readonly voice?: SpeechVoice };

/**
 * Who plays the caller: a robot that plays a CallerScript against a BrainTransport the way a
 * voice transport would, with text where the audio would be. It hears `say` lines, reports what
 * was heard, sends the next input, and ends the call.
 *
 * The order it keeps is the contract's (src/http/brain/app.ts) and what the brain allows today
 * (docs/runbooks/voice_loop.md, "What a transport must do today"):
 * - a turn's stream is always read to its end, an interrupted one included;
 * - the report of what was heard of a turn is sent BEFORE the next input (or rides inside it,
 *   `report_via: "input"`); a read-back can only be confirmed after it was reported as heard;
 * - a caller who cuts in or hangs up mid-turn is reported at once, as the words heard with
 *   `was_interrupted: true`, while the stream is read on; a hang-up ends the call after that;
 * - a cut-in or hang-up that in fact heard the whole turn is recorded as not interrupted.
 *
 * Time is read only from the injected clock, and only around what is measured.
 */
class RobotCall {
	private readonly transcript: TranscriptEntry[] = [];
	/** The turn heard and not yet reported (every turn is reported before the next begins). */
	private pending: HeardTurn | null = null;
	private callId: string | null = null;
	/** Set when the call is over before the script is: the brain hung up, or the caller did. */
	private endReason: CallEndReason | undefined;
	/** The greeting was the brain's call-limit path: the script is not played. */
	private callLimited = false;
	private stepsPlayed = 0;
	private step: number | null = null;
	/** Syntheses running beside the call: each resolves to what went wrong, or to undefined. */
	private readonly speaking: Promise<unknown>[] = [];

	private readonly reports: Reporter;

	constructor(
		private readonly deps: RobotCallerDeps,
		private readonly script: CallerScript,
		private readonly options: PlayOptions,
	) {
		this.reports = new Reporter(
			deps,
			this.transcript,
			() => this.id,
			options.report_via ?? "spoken",
		);
	}

	async play(): Promise<CallResult> {
		let summary: CallSummary | null = null;
		let failure: CallResult["failure"];
		try {
			await this.start();
			for (const [index, step] of this.script.steps.entries()) {
				if (this.endReason !== undefined || this.callLimited) break;
				this.step = index;
				await this.playStep(step, index);
				this.stepsPlayed += 1;
			}
			this.step = null;
			summary = await this.finish(this.endReason ?? "caller_hangup");
		} catch (error) {
			if (error instanceof BrainContractError)
				this.deps.recorder.recordContractError(error.reason);
			const typed =
				error instanceof BrainContractError ||
				error instanceof BrainRefusedError ||
				error instanceof BrainTransportError ||
				error instanceof BrainStreamFailed ||
				error instanceof CallResumed;
			failure = {
				step: this.step,
				error: error instanceof Error ? error.name : typeof error,
				message: typed ? error.message : "an unexpected error (see its name)",
			};
			// The transport's duty when it gives up on a call: tell the brain, whatever it answers.
			const id = this.callId;
			if (id !== null)
				summary = await Promise.resolve()
					.then(() => this.deps.transport.end(id, "provider_failure"))
					.catch(() => null);
		}
		// The last synthesis may outlast the call. One that failed fails the call: a turn with
		// no audio must not pass as a run with nothing to measure.
		const unspoken = (await Promise.all(this.speaking)).find(
			(error) => error !== undefined,
		);
		if (unspoken !== undefined)
			failure ??= {
				step: null,
				error: unspoken instanceof Error ? unspoken.name : typeof unspoken,
				message: "the voice did not synthesize a line",
			};
		// A failure wins: a capped call that then broke the contract is a failed call.
		const limited = this.callLimited && failure === undefined;
		// The script's point is every step played: a call ended before its last one did not reach it.
		const steps = this.script.steps.length;
		const cut =
			failure === undefined && !limited && this.stepsPlayed < steps
				? {
						steps_played: this.stepsPlayed,
						steps,
						end_reason: this.endReason ?? "caller_hangup",
					}
				: undefined;
		this.deps.recorder.recordCall({
			script: this.script.name,
			completed: failure === undefined && !limited && cut === undefined,
			...(limited ? { call_limited: true } : {}),
			...(cut === undefined ? {} : { cut_short: true }),
		});
		return {
			script: this.script.name,
			seed: this.options.seed,
			provider_call_id: this.options.provider_call_id,
			call_id: this.callId,
			outcome:
				failure !== undefined
					? "failed"
					: limited
						? "call_limited"
						: cut !== undefined
							? "cut_short"
							: "completed",
			...(failure === undefined ? {} : { failure }),
			...(cut === undefined ? {} : { cut_short: cut }),
			summary,
			steps_played: this.stepsPlayed,
			transcript: this.transcript,
		};
	}

	private get id(): string {
		if (this.callId === null) throw new Error("the call has not started");
		return this.callId;
	}

	private async start(): Promise<void> {
		const { provider, provider_call_id, from_e164 } = this.options;
		await this.turn("greeting", async () => {
			const started = await this.deps.transport.startCall({
				provider,
				provider_call_id,
				...(from_e164 == null ? {} : { from_e164 }),
			});
			this.transcript.push({
				kind: "brain",
				event: {
					type: "call",
					call_id: started.call_id,
					...(started.resumed ? { resumed: true as const } : {}),
				},
			});
			// A resumed call is not this robot's to play or to end: its id is never taken.
			if (started.resumed) {
				await started.events.return?.();
				throw new CallResumed();
			}
			this.callId = started.call_id;
			return started.events;
		});
		// A capped call is answered by code, with no model: the script would only measure that.
		if (isCallLimitGreeting(this.pending?.says ?? [])) {
			this.callLimited = true;
			this.transcript.push({ kind: "call_limited" });
		}
	}

	private async playStep(step: CallerStep, index: number): Promise<void> {
		const { recorder } = this.deps;
		if (step.kind === "confirm_read_back")
			return this.confirmReadBack(step, index);
		const { seed, letter_z } = this.options;
		const utterance = utteranceOf(step, seed, index, letter_z);
		for (const applied of utterance.channel?.applied ?? [])
			recorder.recordDistortion(applied.kind);
		for (const kind of utterance.channel?.skipped ?? [])
			recorder.recordSkippedDistortion(kind);
		const cut = await this.say(index, utterance);
		if (step.kind !== "hangup_mid_turn") return;
		// Report, then end: what was heard went to the brain while the turn was still coming.
		this.transcript.push({
			kind: "hangup",
			mid_turn: cut,
			after_says: step.after_says,
		});
		recorder.recordHangup({ mid_turn: cut });
		this.endReason ??= "caller_hangup";
	}

	private async confirmReadBack(
		step: Extract<CallerStep, { kind: "confirm_read_back" }>,
		index: number,
	): Promise<void> {
		const allowed = step.max_corrections ?? 2;
		let mismatches = 0;
		for (;;) {
			if (this.endReason !== undefined) break;
			const heard = emittedText(this.pending?.says ?? []).replace(/\D/g, "");
			const matched = heard.includes(step.expect_digits);
			this.transcript.push({
				kind: "read_back_check",
				step: index,
				expected_digits: step.expect_digits,
				heard_digits: heard,
				matched,
			});
			if (matched) {
				await this.say(index, { input: { kind: "speech", text: step.yes } });
				this.deps.recorder.recordReadBack({ mismatches, confirmed: true });
				return;
			}
			// No digits at all is not a read-back to correct: the caller has nothing to answer.
			if (heard === "") break;
			mismatches += 1;
			if (mismatches > allowed) break;
			await this.say(index, {
				input: { kind: "speech", text: step.correction },
			});
		}
		this.deps.recorder.recordReadBack({ mismatches, confirmed: false });
	}

	/**
	 * Reports what was heard of the last turn, then sends one caller input and hears its turn.
	 * True when the caller cut that turn short while it was streaming.
	 */
	private async say(step: number, utterance: Utterance): Promise<boolean> {
		const { input, channel, heard_words, interrupt } = utterance;
		const carried = await this.reportPending(heard_words, true);
		this.transcript.push({
			kind: "caller",
			step,
			input,
			...(channel === undefined ? {} : { channel }),
		});
		return this.turn(
			"input",
			() =>
				this.deps.transport.input(
					this.id,
					input,
					carried === undefined ? {} : { spoken: carried.report },
				),
			{
				...(interrupt === undefined ? {} : { interrupt }),
				...(carried === undefined ? {} : { carried: carried.settle }),
			},
		);
	}

	/** Reports the turn heard and not yet reported (robot_reports.ts), leaving none pending. */
	private reportPending(heardWords: number | undefined, mayCarry: boolean) {
		const turn = this.pending;
		this.pending = null;
		return this.reports.afterTurn(turn, heardWords, mayCarry);
	}

	/**
	 * Synthesizes a turn's first line beside the stream; nothing on the call waits for it.
	 * `heard.first_say_ms` is set by the time any synthesis resolves.
	 */
	private speak(voice: SpeechVoice, text: string, heard: Heard): void {
		const { now, recorder } = this.deps;
		const synthesize = async (): Promise<void> => {
			const started = now();
			await voice.synthesize({ text, signal: new AbortController().signal });
			const synth_ms = now() - started;
			if (heard.first_say_ms !== null)
				recordFirstAudio(recorder, {
					first_say_ms: heard.first_say_ms,
					synth_ms,
				});
		};
		this.speaking.push(
			synthesize().then(
				() => undefined,
				(error: unknown) => error ?? new Error("synthesis failed"),
			),
		);
	}

	/**
	 * Opens one streamed turn, hears it to its end, measures it, and acts on what the brain asked
	 * for. True when the caller cut it short while it was streaming.
	 */
	private async turn(
		kind: TurnKind,
		open: () => Promise<TurnStream>,
		extra: {
			interrupt?: Interruption;
			carried?: (result: ReportResult) => void;
		} = {},
	): Promise<boolean> {
		const { now, recorder } = this.deps;
		const { interrupt } = extra;
		const bargeIn = interrupt?.as === "barge_in";
		const sent = now();
		const heard = newHeard();
		const mid: { report?: MidStreamReport } = {};
		try {
			const stream = await open().catch((error: unknown) => {
				heard.carried = "failed";
				throw error;
			});
			await listen(stream, heard, {
				now,
				sent,
				carried_report: extra.carried !== undefined,
				...(interrupt === undefined
					? {}
					: {
							interrupt: {
								after_says: interrupt.after_says,
								run: (turn) => {
									mid.report = this.reports.midStream(
										turn,
										interrupt.heard_words,
									);
								},
							},
						}),
				onEvent: (event) => {
					this.transcript.push({ kind: "brain", event });
					// Told of an event before it is taken in: no turn yet means this is its first line.
					const { voice } = this.deps;
					if (
						voice !== undefined &&
						event.type === "say" &&
						heard.turn === null
					)
						this.speak(voice, event.text, heard);
				},
			});
		} catch (error) {
			if (mid.report !== undefined)
				await this.reports.settle(mid.report, null, bargeIn);
			throw error;
		} finally {
			extra.carried?.(heard.carried);
			recorder.recordTurn({
				script: this.script.name,
				kind,
				client_first_say_ms: heard.first_say_ms,
				client_turn_ms: heard.turn_ms,
				brain: heard.metrics,
			});
		}
		let cut = false;
		if (mid.report !== undefined)
			cut = await this.reports.settle(
				mid.report,
				emittedText(heard.turn?.says ?? []),
				bargeIn,
			);
		else {
			// Nothing was reported mid-stream: the turn is reported, in full, before the next input.
			this.pending = heard.turn;
			if (bargeIn) this.reports.notInterrupted();
		}
		for (const action of heard.actions) {
			if (action.kind === "hangup") this.endReason = "assistant_hangup";
			else if (action.kind === "voicemail") this.endReason = "voicemail";
			else if (action.kind === "transfer") await this.transfer();
		}
		return cut;
	}

	/** The brain asked for a transfer: the transport reports how it went, as the script says. */
	private async transfer(): Promise<void> {
		const result = this.script.transfer_result ?? "failed";
		await this.reportPending(undefined, false);
		this.transcript.push({ kind: "transfer_result", result });
		await this.turn("transfer_result", () =>
			this.deps.transport.transferResult(this.id, result),
		);
		if (result === "connected") this.endReason = "transferred";
	}

	private async finish(reason: CallEndReason): Promise<CallSummary> {
		await this.reportPending(undefined, false);
		const summary = await this.deps.transport.end(this.id, reason);
		this.transcript.push({ kind: "end", reason });
		return summary;
	}
}

/** Plays one script as one call and returns its summary and full transcript. It does not throw. */
export function playScript(
	deps: RobotCallerDeps,
	script: CallerScript,
	options: PlayOptions,
): Promise<CallResult> {
	return new RobotCall(deps, script, options).play();
}
