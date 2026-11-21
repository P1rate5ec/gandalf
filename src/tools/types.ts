import type { z } from "zod";
import type { ConfirmSource } from "../domain/confirmation/index.js";
import type { FactLedger } from "../domain/safety/index.js";
import type { ServiceDeps } from "../services/deps.js";
import type { ToolTier } from "./registry_checks.js";

/**
 * The shapes every tool and the registry share. Kept apart from `registry.ts`, which
 * re-exports them; the tier rules live in the registry module (`registry.ts` and its
 * `registry_*.ts` files) and nowhere else.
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
}

/**
 * A typed tool. A committing tool proposes in `execute` and changes state only
 * in `commit`, which runs after a server-checked confirmation. `payload` is the
 * schema of what `execute` proposed; the registry re-validates the stored payload
 * with it before `commit`. Moved here from `registry.ts` (wave 3 task 3b), which re-exports it.
 */
export interface ToolDefinition<Args, Payload = Args> {
	name: string;
	scope: "public" | "owner";
	description: string;
	args: z.ZodType<Args>;
	tier: ToolTier;
	payload?: z.ZodType<Payload>;
	execute(ctx: ToolContext, args: Args): Promise<ToolResult>;
	commit?(ctx: ToolContext, payload: Payload): Promise<ToolResult>;
}

/** Erased form held by a registry. */
export type AnyToolDefinition = ToolDefinition<unknown, unknown>;

export function defineTool<Args, Payload = Args>(
	definition: ToolDefinition<Args, Payload>,
): AnyToolDefinition {
	return definition as unknown as AnyToolDefinition;
}
