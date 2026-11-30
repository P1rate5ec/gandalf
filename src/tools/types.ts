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
	 * The call's fact ledger (the session's `core.ledger`). No tool reads it yet: read-back
	 * fragments are guarded with an empty ledger (task 4 ruling).
	 */
	ledger: FactLedger;
	/**
	 * Task 15 round 2 (ER-7): true once the session's end began (`end()` was called). The commit
	 * reads it under the call's lock and refuses (`call_ended`); absent outside a session.
	 */
	call_ended?: () => boolean;
	/**
	 * P6b-1c: the session's own transfer requests (transfer_to_human). `decided` notes the id of
	 * the `transfer_requested` row of a transfer decided in the running turn; `withdrawn` gives
	 * the request rows whose transfer this session withdrew (its turn was cut before the carrier
	 * got it), which the call's transfer guard does not count as under way for this session.
	 * Absent outside a session.
	 */
	transfers?: {
		decided: (request_id: number) => void;
		withdrawn: () => ReadonlySet<number>;
	};
}
