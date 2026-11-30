import type { ConfirmSource } from "../domain/confirmation/index.js";
import type { FactLedger } from "../domain/safety/index.js";
import type { ServiceDeps } from "../services/deps.js";

/**
 * The shapes every tool and the registry share. Kept apart from `registry.ts`, which
 * re-exports them; the tier check itself lives in `registry.ts` and nowhere else.
 */

export type ToolStatus =
	| "ok"
	| "needs_confirmation"
	| "needs_correction"
	| "unknown"
	| "unavailable"
	| "refused"
	| "error";

export type SessionEffect =
	| { type: "transfer"; target_e164: string; reason: string }
	| { type: "end_call"; reason: string }
	| { type: "mark_urgent" }
	| { type: "caller_asked_for_human" };

export interface ToolResult {
	status: ToolStatus;
	code?: string;
	data?: Record<string, unknown>;
	/**
	 * Server-built words the server itself speaks to the caller (K-02): read-backs,
	 * quotes, outcome lines. Built by code; never shown to the model as a field.
	 */
	speak?: string;
	effects?: SessionEffect[];
}

export interface CallContext {
	call_id: string;
	from_e164: string | null;
	latest_caller_seq: number;
	/** "text": typed messages, which nobody can transfer; absent is a phone call. */
	channel?: "text";
}

export interface ConfirmRequest {
	action_id: string;
	source: ConfirmSource;
	dtmf_digits?: string;
}

export interface ToolContext {
	deps: ServiceDeps;
	call: CallContext;
	/**
	 * The call's fact ledger (the session's `core.ledger`). Read-back fragments are guarded
	 * with an empty ledger (task 4 ruling). `evaluate_offer` reads its caller-stated amounts
	 * (F-7 S-1) and notes an offer left to the owner (F-7 S-2).
	 */
	ledger: FactLedger;
	/**
	 * Task 15 round 2 (ER-7): true once the session's end began (`end()` was called). The commit
	 * reads it under the call's lock and refuses (`call_ended`); absent outside a session.
	 */
	call_ended?: () => boolean;
}
