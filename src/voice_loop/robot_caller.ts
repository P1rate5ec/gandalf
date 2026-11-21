import {
	BrainContractError,
	BrainRefusedError,
	BrainTransportError,
} from "./errors.js";
import type { TurnKind } from "./latency_recorder.js";
import {
	type CallResult,
	CallResumed,
	type PlayOptions,
	type ReportResult,
	type RobotDeps,
	type TranscriptEntry,
} from "./robot_types.js";
import type { CallerScript, CallerStep } from "./script.js";
import type { SpokenReport, TurnStream } from "./transport.js";
import {
	BrainStreamFailed,
	type HeardTurn,
	listen,
	newHeard,
} from "./turn_listener.js";
import { type Utterance, utteranceOf } from "./utterance.js";
import type { CallEndReason, CallSummary } from "./wire.js";
import { emittedText, wordPrefix } from "./word_prefix.js";

export type * from "./robot_types.js";
export { CallResumed } from "./robot_types.js";
export { BrainStreamFailed } from "./turn_listener.js";

const REPORT_REFUSALS: ReadonlySet<string> = new Set([
	"turn_not_found",
	"spoken_not_a_prefix",
	"spoken_not_shorter",
]);

/**
 * Who plays the caller: a robot that plays a CallerScript against a BrainTransport the way a
 * voice transport would, with text where the audio would be. It hears `say` lines, reports what
 * was heard, sends the next input, and ends the call.
 *
 * The order it keeps is the contract's (src/http/brain/app.ts): a turn's stream is read to its
 * end; the report of what was heard of that turn is sent BEFORE the next input (or rides inside
 * it, `report_via: "input"`); a turn the caller cut in on is reported as its first words with
 * `was_interrupted: true`. A read-back can only be confirmed after it was reported as heard in
 * full, so a robot that got this order wrong would commit nothing.
 *
 * Time is read only from the injected clock, and only around what is measured.
 */
class RobotCall {
	private readonly transcript: TranscriptEntry[] = [];
	/** Turns heard and not yet reported, oldest first. */
	private pending: HeardTurn[] = [];
	private callId: string | null = null;
	/** Set when the call is over before the script is: the brain hung up, or the caller did. */
	private endReason: CallEndReason | undefined;
	private stepsPlayed = 0;
	private step: number | null = null;

	constructor(
		private readonly deps: RobotDeps,
		private readonly script: CallerScript,
		private readonly options: PlayOptions,
	) {}

	async play(): Promise<CallResult> {
		let summary: CallSummary | null = null;
		let failure: CallResult["failure"];
		try {
			await this.start();
			for (const [index, step] of this.script.steps.entries()) {
				if (this.endReason !== undefined) break;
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
			if (this.callId !== null)
				summary = await this.deps.transport
					.end(this.callId, "provider_failure")
					.catch(() => null);
		}
		this.deps.recorder.recordCall({
			script: this.script.name,
			completed: failure === undefined,
		});
		return {
			script: this.script.name,
			seed: this.options.seed,
			provider_call_id: this.options.provider_call_id,
			call_id: this.callId,
			outcome: failure === undefined ? "completed" : "failed",
			...(failure === undefined ? {} : { failure }),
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
		const { provider, provider_call_id } = this.options;
		await this.turn("greeting", async () => {
			const started = await this.deps.transport.startCall({
				provider,
				provider_call_id,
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
	}

	private async playStep(step: CallerStep, index: number): Promise<void> {
		if (step.kind === "confirm_read_back")
			return this.confirmReadBack(step, index);
		const utterance = utteranceOf(step, this.options.seed, index);
		for (const applied of utterance.channel?.applied ?? [])
			this.deps.recorder.recordDistortion(applied.kind);
		const ended = await this.say(index, utterance);
		if (step.kind !== "hangup_mid_turn") return;
		// A turn shorter than `after_says` was heard to its end: an ordinary hang-up, reported in full.
		this.transcript.push({
			kind: "hangup",
			mid_turn: !ended,
			after_says: step.after_says,
		});
		// Nothing is reported for a turn the caller left: the call is over.
		if (!ended) this.pending = [];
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
			const heard = emittedText(this.pending.at(-1)?.says ?? []).replace(
				/\D/g,
				"",
			);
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

	/** Reports what was heard of the turns so far, then sends one caller input and hears its turn. */
	private async say(step: number, utterance: Utterance): Promise<boolean> {
		const { input, channel, heard_words, stop_after_says } = utterance;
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
				...(stop_after_says === undefined ? {} : { stop_after_says }),
				...(carried === undefined ? {} : { carried: carried.settle }),
			},
		);
	}

	/**
	 * Sends the report of every turn heard and not yet reported. With `mayCarry` and
	 * `report_via: "input"` the last one is not sent but returned, to ride inside the next input.
	 */
	private async reportPending(
		heardWords: number | undefined,
		mayCarry: boolean,
	): Promise<
		{ report: SpokenReport; settle: (result: ReportResult) => void } | undefined
	> {
		const turns = this.pending;
		this.pending = [];
		const last = turns.pop();
		for (const turn of turns)
			await this.sendReport(
				{
					turn_id: turn.turn_id,
					text: emittedText(turn.says),
					was_interrupted: false,
				},
				false,
			);
		if (last === undefined) return undefined;
		const whole = emittedText(last.says);
		const bargeIn = heardWords !== undefined;
		const report: SpokenReport = {
			turn_id: last.turn_id,
			text: bargeIn ? wordPrefix(whole, heardWords).text : whole,
			was_interrupted: bargeIn,
		};
		if (!mayCarry || this.options.report_via !== "input") {
			await this.sendReport(report, bargeIn);
			return undefined;
		}
		const entry: TranscriptEntry = {
			kind: "report",
			via: "input",
			...report,
			result: "accepted",
		};
		this.transcript.push(entry);
		return {
			report,
			settle: (result) => {
				entry.result = result;
				this.noteReport(result, bargeIn, null);
			},
		};
	}

	private async sendReport(
		report: SpokenReport,
		bargeIn: boolean,
	): Promise<void> {
		const sent = bargeIn ? this.deps.now() : 0;
		let result: ReportResult = "accepted";
		try {
			await this.deps.transport.spoken(this.id, report);
		} catch (error) {
			if (
				!(error instanceof BrainRefusedError && REPORT_REFUSALS.has(error.kind))
			) {
				if (bargeIn)
					this.deps.recorder.recordBargeIn({
						outcome: "failed",
						report_ms: null,
					});
				throw error;
			}
			result = error.kind as ReportResult;
		}
		this.transcript.push({ kind: "report", via: "spoken", ...report, result });
		this.noteReport(result, bargeIn, bargeIn ? this.deps.now() - sent : null);
	}

	private noteReport(
		result: ReportResult,
		bargeIn: boolean,
		ms: number | null,
	): void {
		// The robot only ever reports a prefix of what it heard: a refusal means the two sides
		// disagree about the contract.
		if (result !== "accepted")
			this.deps.recorder.recordContractError("report_refused");
		if (bargeIn)
			this.deps.recorder.recordBargeIn({ outcome: result, report_ms: ms });
	}

	/** Opens one streamed turn, hears it, measures it, and acts on what the brain asked for. True when it was heard to its end. */
	private async turn(
		kind: TurnKind,
		open: () => Promise<TurnStream>,
		extra: {
			stop_after_says?: number;
			carried?: (result: ReportResult) => void;
		} = {},
	): Promise<boolean> {
		const { now, recorder } = this.deps;
		const sent = now();
		const heard = newHeard();
		try {
			const stream = await open().catch((error: unknown) => {
				heard.carried = "failed";
				throw error;
			});
			await listen(stream, heard, {
				now,
				sent,
				...(extra.stop_after_says === undefined
					? {}
					: { stop_after_says: extra.stop_after_says }),
				onEvent: (event) => this.transcript.push({ kind: "brain", event }),
			});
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
		this.pending.push(...heard.turns);
		for (const action of heard.actions) {
			if (action.kind === "hangup") this.endReason = "assistant_hangup";
			else if (action.kind === "voicemail") this.endReason = "voicemail";
			else if (action.kind === "transfer") await this.transfer();
		}
		return heard.turn_ms !== null;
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
	deps: RobotDeps,
	script: CallerScript,
	options: PlayOptions,
): Promise<CallResult> {
	return new RobotCall(deps, script, options).play();
}
