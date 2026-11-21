import { BrainRefusedError } from "./errors.js";
import type { BargeInSample, BargeInWhen } from "./latency_recorder.js";
import type {
	ReportResult,
	RobotDeps,
	TranscriptEntry,
} from "./robot_types.js";
import type { SpokenReport } from "./transport.js";
import type { HeardTurn } from "./turn_listener.js";
import { emittedText, wordPrefix } from "./word_prefix.js";

/**
 * The robot caller's reports of what the caller heard (the `/spoken` half of robot_caller.ts):
 * what goes in each report, how it is sent, and what is recorded of its answer. Three cases: a
 * turn heard in full; a cut-in after the turn had streamed (its first words, interrupted); and
 * a cut-in or hang-up while the turn is still streaming, reported at once and settled when the
 * turn is over.
 */

const REPORT_REFUSALS: ReadonlySet<string> = new Set([
	"turn_not_found",
	"spoken_not_a_prefix",
	"spoken_not_shorter",
]);
/** The refusal a report got, when the error is one of the three the contract gives a report. */
const refusalOf = (error: unknown): ReportResult | undefined =>
	error instanceof BrainRefusedError && REPORT_REFUSALS.has(error.kind)
		? (error.kind as ReportResult)
		: undefined;

const notInterrupted = (when: BargeInWhen): BargeInSample => ({
	outcome: "not_interrupted",
	report_ms: null,
	when,
});
const failed = (when: BargeInWhen): BargeInSample => ({
	outcome: "failed",
	report_ms: null,
	when,
});
const wordsIn = (text: string): number => wordPrefix(text, 0).total;

/** Whether a report belongs to a barge-in step, and whether anything was in fact cut. */
type BargeMark = "none" | "cut" | "whole";
type ReportEntry = Extract<TranscriptEntry, { kind: "report" }>;

/** A report sent while its turn was still streaming, and its answer (which never rejects). */
export interface MidStreamReport {
	readonly entry: ReportEntry;
	readonly sent: number;
	readonly answer: Promise<{ ok: true } | { ok: false; error: unknown }>;
}

export class Reporter {
	constructor(
		private readonly deps: RobotDeps,
		/** The call's transcript: every report is entered where it happened. */
		private readonly transcript: TranscriptEntry[],
		private readonly callId: () => string,
		private readonly via: "spoken" | "input",
	) {}

	/** A cut-in the script asked for mid-stream that found the turn already over: it cut nothing. */
	notInterrupted(): void {
		this.deps.recorder.recordBargeIn(notInterrupted("mid_stream"));
	}

	/**
	 * Sends the report of `turn`, the turn heard and not yet reported: in full, or, for a cut-in after
	 * `heardWords` words, that prefix as interrupted. With `mayCarry` and `report_via: "input"`
	 * it is not sent but returned, to ride inside the next input.
	 */
	async afterTurn(
		turn: HeardTurn | null,
		heardWords: number | undefined,
		mayCarry: boolean,
	): Promise<
		{ report: SpokenReport; settle: (result: ReportResult) => void } | undefined
	> {
		if (turn === null) {
			// A cut-in on a turn that said nothing cut nothing.
			if (heardWords !== undefined)
				this.deps.recorder.recordBargeIn(notInterrupted("idle"));
			return undefined;
		}
		const whole = emittedText(turn.says);
		const prefix =
			heardWords === undefined ? undefined : wordPrefix(whole, heardWords);
		// A caller who heard every word interrupted nothing: the turn is reported in full.
		const cut = prefix !== undefined && prefix.heard < prefix.total;
		const mark: BargeMark =
			prefix === undefined ? "none" : cut ? "cut" : "whole";
		const report: SpokenReport = {
			turn_id: turn.turn_id,
			text: cut ? prefix.text : whole,
			was_interrupted: cut,
		};
		if (!mayCarry || this.via !== "input") {
			await this.sendReport(report, mark);
			return undefined;
		}
		const entry: ReportEntry = {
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
				this.noteReport(result, mark, null);
			},
		};
	}

	private async sendReport(
		report: SpokenReport,
		mark: BargeMark,
	): Promise<void> {
		const sent = mark === "cut" ? this.deps.now() : null;
		let result: ReportResult = "accepted";
		try {
			await this.deps.transport.spoken(this.callId(), report);
		} catch (error) {
			const refusal = refusalOf(error);
			if (refusal === undefined) {
				if (mark !== "none") this.deps.recorder.recordBargeIn(failed("idle"));
				throw error;
			}
			result = refusal;
		}
		this.transcript.push({ kind: "report", via: "spoken", ...report, result });
		this.noteReport(
			result,
			mark,
			sent === null ? null : this.deps.now() - sent,
		);
	}

	private noteReport(
		result: ReportResult,
		mark: BargeMark,
		ms: number | null,
	): void {
		const { recorder } = this.deps;
		// The robot only ever reports a prefix of what it heard: a refusal means the two sides
		// disagree about the contract. A report that got no answer is a transport failure instead.
		if (REPORT_REFUSALS.has(result))
			recorder.recordContractError("report_refused");
		if (mark === "none") return;
		// Every report that comes this way was sent, or carried, with nothing streaming: idle.
		if (result === "failed") recorder.recordBargeIn(failed("idle"));
		else if (result === "accepted" && mark === "whole")
			recorder.recordBargeIn(notInterrupted("idle"));
		else
			recorder.recordBargeIn({ outcome: result, report_ms: ms, when: "idle" });
	}

	/**
	 * The caller cut in (or left) while the turn was still streaming: the words heard so far go
	 * to `/spoken` at once, as interrupted. The request is not awaited here; the listener reads on.
	 */
	midStream(turn: HeardTurn, heardWords: number | undefined): MidStreamReport {
		const whole = emittedText(turn.says);
		const report: SpokenReport = {
			turn_id: turn.turn_id,
			text:
				heardWords === undefined ? whole : wordPrefix(whole, heardWords).text,
			was_interrupted: true,
		};
		const entry: ReportEntry = {
			kind: "report",
			via: "spoken",
			...report,
			result: "accepted",
		};
		this.transcript.push(entry);
		const sent = this.deps.now();
		let request: Promise<void>;
		try {
			request = this.deps.transport.spoken(this.callId(), report);
		} catch (error) {
			request = Promise.reject(error);
		}
		const answer = request.then(
			() => ({ ok: true as const }),
			(error: unknown) => ({ ok: false as const, error }),
		);
		return { entry, sent, answer };
	}

	/**
	 * Settles a report sent mid-stream once its turn is over: `whole` is the turn as heard to its
	 * end, or null when the turn itself failed. True when the turn was in fact cut short. A report
	 * that got no answer is thrown, unless the turn's own failure is already on its way out.
	 */
	async settle(
		cut: MidStreamReport,
		whole: string | null,
		bargeIn: boolean,
	): Promise<boolean> {
		const { recorder, now } = this.deps;
		const answer = await cut.answer;
		const refusal = answer.ok ? undefined : refusalOf(answer.error);
		const result: ReportResult = answer.ok ? "accepted" : (refusal ?? "failed");
		cut.entry.result = result;
		if (refusal !== undefined) recorder.recordContractError("report_refused");
		if (whole === null || result === "failed") {
			if (bargeIn) recorder.recordBargeIn(failed("mid_stream"));
			if (whole !== null && !answer.ok) throw answer.error;
			return false;
		}
		const heardAll = wordsIn(cut.entry.text) >= wordsIn(whole);
		if (bargeIn)
			recorder.recordBargeIn(
				heardAll && result === "accepted"
					? notInterrupted("mid_stream")
					: {
							outcome: result,
							report_ms: now() - cut.sent,
							when: "mid_stream",
						},
			);
		return !heardAll;
	}
}
