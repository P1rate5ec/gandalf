import type {
	CallEndReason,
	CallSummary,
	Readiness,
	WireEvent,
} from "./wire.js";

/**
 * What a voice transport does over HTTP, as a port: the brain's five POST routes and two health
 * routes (src/http/brain/app.ts), and nothing about who the caller is or what is said when.
 * BrainClient (brain_client.ts) implements it over fetch; the robot caller (robot_caller.ts)
 * and, later, an audio transport depend on this file only.
 */

export type CallerInput =
	| { kind: "speech"; text: string; confidence?: number }
	| { kind: "dtmf"; digits: string }
	| { kind: "silence" };

export interface SpokenReport {
	turn_id: string;
	text: string;
	was_interrupted: boolean;
}

export interface StartCallParams {
	provider: string;
	provider_call_id: string;
	from_e164?: string | null;
	to_e164?: string | null;
}

export interface RequestOptions {
	signal?: AbortSignal;
}

/**
 * The events of one streamed turn. Read it to its end, an interrupted turn included; `return()`
 * gives it up, which is only for a call that is being abandoned (brain_client.ts).
 */
export type TurnStream = AsyncIterableIterator<WireEvent>;

export interface StartedCall {
	call_id: string;
	/** True for a call the brain already knew: no greeting follows. */
	resumed: boolean;
	events: TurnStream;
}

export interface BrainTransport {
	startCall(
		params: StartCallParams,
		options?: RequestOptions,
	): Promise<StartedCall>;
	/** `spoken` carries the previous turn's report inside the input (applied first, atomically). */
	input(
		callId: string,
		input: CallerInput,
		options?: RequestOptions & { spoken?: SpokenReport },
	): Promise<TurnStream>;
	spoken(
		callId: string,
		report: SpokenReport,
		options?: RequestOptions,
	): Promise<void>;
	transferResult(
		callId: string,
		result: "connected" | "failed",
		options?: RequestOptions,
	): Promise<TurnStream>;
	end(
		callId: string,
		reason: CallEndReason,
		options?: RequestOptions,
	): Promise<CallSummary>;
	healthz(options?: RequestOptions): Promise<void>;
	readyz(options?: RequestOptions): Promise<Readiness>;
}

/** The part of `fetch` the client uses, so a test or another runtime can supply it. */
export type FetchLike = (
	url: string,
	init: {
		method: string;
		headers: Record<string, string>;
		body?: string;
		signal: AbortSignal;
	},
) => Promise<Response>;

export interface Timer {
	set(ms: number, run: () => void): unknown;
	clear(handle: unknown): void;
}
