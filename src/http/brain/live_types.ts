import type { LlmClient } from "../../adapters/llm/port.js";
import type { ReplyJudge } from "../../adapters/reply_judge/port.js";
import type { LeadSpool } from "../../adapters/spool/port.js";
import type { EmergencyLexicon } from "../../domain/safety/index.js";
import type { IoTimer } from "../../receptionist/io_bound.js";
import type { OwnerAlerts } from "../../receptionist/owner_alerts.js";
import type { OutputEvent } from "../../receptionist/types.js";
import type { ServiceDeps } from "../../services/deps.js";
import type { LiveRequestsPort } from "../../services/live_requests.js";
import type { ToolRegistry } from "../../tools/registry.js";
import type { CaptureWork } from "./capture_work.js";
import type { DroppedReportCode } from "./embedded_report.js";
import type { BrainLogger } from "./ended_calls.js";

// The live calls' public types, moved out of live_calls.ts unchanged (400-line rule); task 15
// adds `late_input_grace_ms` and the BrainLogger (an error level for the capture's logs).

export interface CallStartInfo {
	provider: string;
	provider_call_id: string;
}

export type LlmSource = LlmClient | ((call: CallStartInfo) => LlmClient);

export interface BrainLimits {
	max_active_calls?: number;
	idle_session_ms?: number;
	/** D-176: the idle limit of a web chat the owner holds (default HELD_CHAT_IDLE_MS). */
	held_idle_session_ms?: number;
	/** EC-8: how long after `/end` caller input is still screened and kept (ended_calls.ts). */
	late_input_grace_ms?: number;
}

export interface LiveCallsDeps {
	services: ServiceDeps;
	llm: LlmSource;
	registry: ToolRegistry;
	lexicon: EmergencyLexicon;
	spool: LeadSpool;
	logger?: BrainLogger;
	monotonic_ms: () => number;
	llm_timeout_ms: number;
	model_failures_tolerated?: number;
	reply_judge: ReplyJudge;
	reply_judge_timeout_ms: number;
	limits?: BrainLimits;
	/** ER-1: bounds every spool append and capture retry (sessions and the keeper). */
	io_timer?: IoTimer | undefined;
	/** D-030 round 3: every session's owner alerts go through the app's one tracker. */
	owner_alerts?: OwnerAlerts;
	/** SB-1 r2 C1: the capture work the app's lock release waits for; default one of its own. */
	capture_work?: CaptureWork | undefined;
	/** D-165: the owner's requests into live calls (src/services/live_requests.ts); absent: none. */
	live_requests?: LiveRequestsPort | undefined;
}

export interface StartParams {
	provider: string;
	provider_call_id: string;
	from_e164: string | null;
	to_e164: string | null;
	/** Absent is a phone call. */
	channel?: "text";
}

/** D-175: an open web chat the owner holds, to be taken up again after a restart. */
export interface ResumeParams {
	provider: string;
	provider_call_id: string;
	from_e164: string | null;
	call_id: string;
	/** The chat's last stored activity: the hold's idle limit counts from it, not from now. */
	last_activity_ms: number;
}

export type StartResult =
	| { resumed: true; call_id: string }
	| {
			resumed: false;
			call_id: string;
			events: AsyncGenerator<OutputEvent>;
	  };

/** An input's turn, and the code of the report it carried when that report was dropped. */
export interface BegunInput {
	events: AsyncGenerator<OutputEvent>;
	droppedReport(): DroppedReportCode | undefined;
}
