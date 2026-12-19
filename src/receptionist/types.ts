import type { LlmClient } from "../adapters/llm/port.js";
import type { ReplyJudge } from "../adapters/reply_judge/port.js";
import type { LeadSpool } from "../adapters/spool/port.js";
import type { EmergencyLexicon } from "../domain/safety/index.js";
import type { CallEndReason } from "../domain/shared/enums.js";
import type { ServiceDeps } from "../services/deps.js";
import type { LiveRequestsPort } from "../services/live_requests.js";
import type { ToolRegistry } from "../tools/registry.js";
import type { IoTimer } from "./io_bound.js";
import type { OwnerAlerts } from "./owner_alerts.js";

/** What the voice transport (or the simulator) hands the brain. */
export type CallerInput =
	| { kind: "speech"; text: string; confidence?: number }
	| { kind: "dtmf"; digits: string }
	| { kind: "silence" };

export type CallAction =
	| { kind: "transfer"; target_e164: string }
	| { kind: "hangup" }
	| { kind: "voicemail" }
	| { kind: "collect_dtmf"; terminator: "#"; max_digits: number };

/** Brain timings of one assistant turn (R-22), from the injected monotonic clock. */
export interface TurnMetrics {
	/** First model request start to its first text delta or tool call; null when no model was called. */
	llm_ttft_ms: number | null;
	/** Caller input received to the first `say` event; null when nothing was said. */
	first_sentence_ms: number | null;
	tool_ms: number;
	llm_calls: number;
	total_ms: number;
}

export const EXPECTS = [
	"open",
	"yes_no",
	"digits",
	"spelled",
	"address",
	"name",
] as const;
export type Expect = (typeof EXPECTS)[number];

export type OutputEvent =
	| { type: "say"; turn_id: string; text: string }
	| { type: "action"; action: CallAction }
	| {
			type: "turn_end";
			turn_id: string;
			/** What kind of answer the turn asked for (expect.ts): how long to wait for it. */
			expect: Expect;
			metrics: TurnMetrics;
	  };

export interface CallSummary {
	call_id: string;
	end_reason: CallEndReason;
	contact_id: string | null;
	lead_ids: string[];
	appointment_ids: string[];
	task_ids: string[];
	product_request_ids: string[];
	is_urgent: boolean;
	turn_count: number;
	metrics: TurnMetrics[];
}

/** The answer to a report of what the caller heard of a turn (K-07). */
export type SpokenResult =
	| { ok: true }
	| { ok: false; code: "unknown_turn" | "not_a_prefix" | "not_shorter" };

/** Why a report carried inside an input was dropped: a refusal code, or a throw (ruling G). */
export type DroppedReportCode =
	| Extract<SpokenResult, { ok: false }>["code"]
	| "error";

export interface CallSession {
	readonly callId: string;
	/** Each turn takes a signal (BR-1): aborted when the caller cut in or the transport went away. */
	greet(signal?: AbortSignal): AsyncIterable<OutputEvent>;
	handleInput(
		input: CallerInput,
		signal?: AbortSignal,
	): AsyncIterable<OutputEvent>;
	/** A report from the transport; the session takes no lock (callers serialise it with the turns). */
	noteSpoken(
		turnId: string,
		spoken: { text: string; was_interrupted: boolean },
	): Promise<SpokenResult>;
	/** The report body itself, for a caller that already holds the call's turn lock. */
	applySpokenReport(
		turnId: string,
		spoken: { text: string; was_interrupted: boolean },
	): Promise<SpokenResult>;
	/** The last turn that emitted text and has no accepted report; a read accessor, no audit. */
	unreportedTurn(): string | undefined;
	/**
	 * Audits `spoken_report_refused` `{ code }` for a report carried inside an input and dropped.
	 * Best effort; never touches the database in spool mode, with an outage pending, or before
	 * the call row exists. It audits this one event and nothing else.
	 */
	auditDroppedReport(code: DroppedReportCode): Promise<void>;
	noteTransferResult(
		result: "connected" | "failed",
		signal?: AbortSignal,
	): AsyncIterable<OutputEvent>;
	/**
	 * D-165: a turn that only carries out the owner's open requests (a web chat's poll for them).
	 * It says nothing when there are none, before the greeting, or after the call was hung up.
	 */
	ownerTurn?(signal?: AbortSignal): AsyncIterable<OutputEvent>;
	/** D-165: a person from the team holds this chat now (the receptionist answers nothing). */
	readonly ownerHolds?: boolean;
	/**
	 * D-175: instead of a greeting, takes up the open web chat `call_id` that the database says the
	 * owner holds (after a brain restart). Nothing is said and no row is made. False, with nothing
	 * changed, when the call is ended, is not this session's chat or is not held (fail closed: the
	 * caller then ends this session unused).
	 */
	resumeHeld?(call_id: string): Promise<boolean>;
	/**
	 * D-175: at a shutdown, whether this session may be dropped with its call row left open, to be
	 * taken up again by `resumeHeld` in the next process. True only for a chat the owner holds, in
	 * normal mode, with nothing owed to storage; anything else is ended as before.
	 */
	suspendHeld?(): Promise<boolean>;
	end(reason: CallEndReason): Promise<CallSummary>;
	/** Task 15 (OR-4, EC-8): after end(), whether the call's capture is still unwritten. */
	captureUnwritten?(): boolean;
	/** Task 15 (EC-8): one more try at an unwritten capture; true once nothing is left to write. */
	retryCapture?(): Promise<boolean>;
}

/** Narrow logging surface; never pass caller text or prompts to it. */
export interface SessionLogger {
	warn(fields: Record<string, unknown>, message: string): void;
}

export interface CallSessionDeps {
	services: ServiceDeps;
	llm: LlmClient;
	registry: ToolRegistry;
	lexicon: EmergencyLexicon;
	spool: LeadSpool;
	logger?: SessionLogger;
	monotonic_ms: () => number;
	llm_timeout_ms: number;
	/** Failed model turns in a row answered by code before the call falls back. Default 0 (R-13). */
	model_failures_tolerated?: number;
	/** K-04: decides a reply to a read-back that is not a plain answer. */
	reply_judge: ReplyJudge;
	reply_judge_timeout_ms: number;
	/** ER-1: bounds every spool append and capture retry (io_bound.ts); a real timer by default. */
	io_timer?: IoTimer;
	/**
	 * D-030 round 3: the process's owner alerts in flight (src/receptionist/owner_alerts.ts). The
	 * session starts its cap alert through it and never waits for it; the brain app drains it.
	 */
	owner_alerts?: OwnerAlerts;
	/**
	 * D-165: the owner's requests into this call (src/services/live_requests.ts), read at each
	 * turn. Absent: nothing from the owner reaches the call.
	 */
	live_requests?: LiveRequestsPort;
}

export interface CallSessionParams {
	provider: string;
	provider_call_id: string;
	from_e164: string | null;
	to_e164: string | null;
	is_simulated: boolean;
	/** "text": typed messages (sms, web chat), the same kernel; absent is a phone call. */
	channel?: "text";
}
