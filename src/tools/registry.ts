import { z } from "zod";
import type { LlmToolSpec } from "../adapters/llm/port.js";
import { recordAudit } from "../services/audit.js";
import { getCall } from "../services/calls.js";
import type { ServiceDeps } from "../services/deps.js";
import {
	confirm,
	declineByDtmf,
	latestProposed,
	recordActionResult,
} from "../services/pending_actions.js";
import {
	claimInvocation,
	completeInvocation,
	IN_PROGRESS,
	type InvocationStatus,
	redactDeepCounting,
} from "../services/tool_invocations.js";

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
	| { type: "speak_verbatim"; text: string }
	| { type: "mark_urgent" }
	| { type: "caller_asked_for_human" };

export interface ToolResult {
	status: ToolStatus;
	code?: string;
	data?: Record<string, unknown>;
	/** Server-built wording the model should use for read-backs and quotes. */
	say?: string;
	effects?: SessionEffect[];
}

export interface CallContext {
	call_id: string;
	from_e164: string | null;
	latest_caller_seq: number;
	last_caller_confidence?: number;
	last_input_kind: "speech" | "dtmf" | "silence" | "none";
}

export interface ConfirmRequest {
	action_id: string;
	source: "model" | "dtmf";
	dtmf_digits?: string;
}

export interface ToolContext {
	deps: ServiceDeps;
	call: CallContext;
	/** Set by the registry: confirms a pending action of this call and runs its owning tool's commit. */
	commitPending?: (request: ConfirmRequest) => Promise<ToolResult>;
}

/** A tool's harm tier (K-01). The registry alone decides what each tier may do. */
export type ToolTier = 0 | 1 | 2 | 3 | 4;

/** The only tiers whose tools may define `commit` and `payload`. */
export const COMMITTABLE_TIERS: readonly ToolTier[] = [2, 3];

/**
 * A typed tool. A committing tool proposes in `execute` and changes state only
 * in `commit`, which runs after a server-checked confirmation. `payload` is the
 * schema of what `execute` proposed; the registry re-validates the stored payload
 * with it before `commit`.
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

export class ToolRegistryError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ToolRegistryError";
	}
}

const TOOL_CALL_ID = z.string().min(1).max(200);

const CONFIRM_GUIDANCE: Readonly<Record<string, string>> = {
	no_caller_turn_since_read_back:
		"Read the details back and wait for the caller to answer before calling confirm_action.",
	dtmf_required:
		"Recognition was unclear: ask the caller to press 1 to confirm or 2 to change.",
	dtmf_declined:
		"The caller pressed 2: ask what needs to change, then call the tool again.",
	dtmf_invalid: "Ask the caller to press 1 to confirm or 2 to change.",
	expired:
		"The read-back expired: call the tool again to read the details back.",
	already_resolved:
		"That confirmation was already used or replaced; use the latest confirmation_id.",
	payload_changed:
		"The details changed: call the tool again to read them back.",
	not_found:
		"No such confirmation in this call; call the tool again to read the details back.",
	no_pending_action: "There is nothing waiting for confirmation.",
	read_back_not_spoken:
		"The caller has not heard the read-back yet: speak the `say` text exactly as given, wait for the caller's answer, then confirm.",
};

/** Tool names the audit trail may record as attempted (no free text in audit data). */
const SAFE_TOOL_NAME = /^[a-z_][a-z0-9_]{0,63}$/;

function invocationStatus(status: ToolStatus): InvocationStatus {
	if (status === "error") return "error";
	if (status === "refused" || status === "needs_correction") return "refused";
	return "ok";
}

function errorClass(error: unknown): string {
	return error instanceof Error ? error.constructor.name : typeof error;
}

/** K-01: a missing or unknown tier, or a commit the tier does not allow, throws. */
function checkTier(definition: AnyToolDefinition): void {
	const { name, tier } = definition;
	if (!Number.isInteger(tier) || tier < 0 || tier > 4)
		throw new ToolRegistryError(`tool ${name} has no valid tier`);
	const hasCommit = definition.commit !== undefined;
	const hasPayload = definition.payload !== undefined;
	if (!COMMITTABLE_TIERS.includes(tier)) {
		if (hasCommit || hasPayload)
			throw new ToolRegistryError(`tier ${tier} tool ${name} cannot commit`);
	} else if (tier === 2 && !(hasCommit && hasPayload)) {
		throw new ToolRegistryError(`tier 2 tool ${name} needs commit and payload`);
	} else if (tier === 3 && hasCommit !== hasPayload) {
		throw new ToolRegistryError(
			`tier 3 tool ${name} needs both commit and payload or neither`,
		);
	}
}

/**
 * One registry per scope. Permissions are fixed at construction (T-01): a
 * definition of another scope, a tier that is invalid or does not match the
 * tool's commit (K-01), or a duplicate name makes the constructor throw.
 */
export class ToolRegistry {
	private readonly byName = new Map<string, AnyToolDefinition>();
	private readonly toolSpecs: LlmToolSpec[];

	constructor(
		readonly scope: "public" | "owner",
		definitions: readonly AnyToolDefinition[],
	) {
		for (const definition of definitions) {
			if (definition.scope !== scope) {
				throw new ToolRegistryError(
					`tool ${definition.name} has scope ${definition.scope}, registry is ${scope}`,
				);
			}
			checkTier(definition);
			if (this.byName.has(definition.name))
				throw new ToolRegistryError(`duplicate tool ${definition.name}`);
			this.byName.set(definition.name, definition);
		}
		this.toolSpecs = [...this.byName.values()].map((definition) => {
			const { $schema: _ignored, ...schema } = z.toJSONSchema(definition.args, {
				io: "input",
			}) as Record<string, unknown>;
			if (schema.type !== "object" || schema.additionalProperties !== false) {
				throw new ToolRegistryError(
					`tool ${definition.name} arguments must be a strict object`,
				);
			}
			return {
				name: definition.name,
				description: definition.description,
				input_schema: schema,
			};
		});
	}

	names(): string[] {
		return [...this.byName.keys()];
	}

	namesAtTier(tier: ToolTier): string[] {
		return [...this.byName.values()]
			.filter((definition) => definition.tier === tier)
			.map((definition) => definition.name);
	}

	specs(): LlmToolSpec[] {
		return this.toolSpecs.map((spec) => ({
			...spec,
			input_schema: structuredClone(spec.input_schema),
		}));
	}

	/** Runs one model tool call: scope, idempotency, validation, execution, storage, audit. */
	async execute(
		ctx: ToolContext,
		name: string,
		rawArgs: unknown,
		tool_call_id: string,
	): Promise<ToolResult> {
		const { deps, call } = ctx;
		const audit = (action: string, data: Record<string, unknown>) =>
			recordAudit(deps.db, {
				actor_type: "receptionist",
				action,
				call_id: call.call_id,
				data,
				at: deps.clock.now(),
			});
		const definition = this.byName.get(name);
		if (definition === undefined) {
			const attempted = String(name);
			await audit("tool_unknown", {
				...(SAFE_TOOL_NAME.test(attempted)
					? { attempted_name: attempted }
					: { attempted_name_length: attempted.length }),
				scope: this.scope,
			});
			return { status: "refused", code: "unknown_tool" };
		}
		const callId = TOOL_CALL_ID.safeParse(tool_call_id);
		const bound = callId.success ? await this.bind(ctx) : undefined;
		if (!callId.success || bound === undefined) {
			return { status: "refused", code: "invalid_call" };
		}
		// R-15 extended (H-2): every string argument is card-redacted before
		// validation, execution and storage, so no service ever receives a PAN.
		const redacted = redactDeepCounting(rawArgs ?? {});
		const args = redacted.value;
		const claim = await claimInvocation(deps, {
			call_id: call.call_id,
			tool_call_id: callId.data,
			tool_name: name,
			args,
		});
		if (!claim.claimed) {
			if (claim.tool_name !== name)
				return { status: "refused", code: "tool_call_id_reused" };
			const stored = claim.result as ToolResult | typeof IN_PROGRESS;
			if (stored.status === IN_PROGRESS.status)
				return { status: "error", code: "duplicate_in_progress" };
			return stored as ToolResult;
		}
		if (redacted.redactions > 0) {
			// R-15 clarified: the count only.
			await audit("card_redacted", { count: redacted.redactions });
		}
		let result: ToolResult;
		const parsed = definition.args.safeParse(args);
		if (!parsed.success) {
			result = {
				status: "needs_correction",
				code: "invalid_arguments",
				data: {
					issues: parsed.error.issues.map((issue) => ({
						path: issue.path.map(String).join("."),
						message: issue.message,
					})),
				},
			};
		} else {
			try {
				result = await definition.execute(this.withCommit(bound), parsed.data);
			} catch (error) {
				await audit("tool_failed", {
					tool_name: name,
					error_class: errorClass(error),
				});
				result = { status: "error", code: "internal" };
			}
		}
		await completeInvocation(deps, claim.id, {
			status: invocationStatus(result.status),
			result: result as unknown as Record<string, unknown>,
		});
		await audit("tool_executed", {
			tool_name: name,
			status: result.status,
			code: result.code ?? null,
		});
		return result;
	}

	/** The keypad path (R-05): 1 confirms and commits, 2 declines, anything else is invalid. No model involved. */
	async confirmByDtmf(
		unbound: ToolContext,
		digits: string,
	): Promise<ToolResult> {
		const ctx = await this.bind(unbound);
		if (ctx === undefined) return this.refusal("not_found");
		const pending = await latestProposed(ctx.deps, ctx.call.call_id);
		if (pending === undefined) return this.refusal("no_pending_action");
		if (digits === "2") {
			const declined = await declineByDtmf(ctx.deps, {
				call_id: ctx.call.call_id,
				action_id: pending.id,
			});
			return this.refusal(declined.ok ? "dtmf_declined" : declined.error.code);
		}
		return this.confirmAndCommit(ctx, {
			action_id: pending.id,
			source: "dtmf",
			dtmf_digits: digits,
		});
	}

	/**
	 * H-1: the caller ID every tool sees is the one stored (normalised) on the call
	 * row, never a value passed in by the session or the transport.
	 */
	private async bind(ctx: ToolContext): Promise<ToolContext | undefined> {
		const row = await getCall(ctx.deps, ctx.call.call_id);
		if (row === undefined) return undefined;
		return { ...ctx, call: { ...ctx.call, from_e164: row.fromE164 } };
	}

	private withCommit(ctx: ToolContext): ToolContext {
		return {
			...ctx,
			commitPending: (request) => this.confirmAndCommit(ctx, request),
		};
	}

	private refusal(code: string): ToolResult {
		return {
			status: "refused",
			code,
			data: {
				guidance: CONFIRM_GUIDANCE[code] ?? "Read the details back again.",
			},
		};
	}

	private async confirmAndCommit(
		ctx: ToolContext,
		request: ConfirmRequest,
	): Promise<ToolResult> {
		const { deps, call } = ctx;
		const confirmed = await confirm(deps, {
			call_id: call.call_id,
			action_id: request.action_id,
			source: request.source,
			...(request.dtmf_digits !== undefined
				? { dtmf_digits: request.dtmf_digits }
				: {}),
		});
		if (!confirmed.ok) return this.refusal(confirmed.error.code);
		const definition = this.byName.get(confirmed.value.tool_name);
		const audit = (action: string, data: Record<string, unknown>) =>
			recordAudit(deps.db, {
				actor_type: request.source === "dtmf" ? "system" : "receptionist",
				action,
				entity_type: "pending_action",
				entity_id: confirmed.value.action_id,
				call_id: call.call_id,
				data,
				at: deps.clock.now(),
			});
		let result: ToolResult;
		if (definition?.commit === undefined || definition.payload === undefined) {
			result = { status: "error", code: "not_committable" };
		} else {
			const payload = definition.payload.safeParse(confirmed.value.payload);
			if (!payload.success) {
				result = { status: "error", code: "invalid_payload" };
			} else {
				try {
					result = await definition.commit(this.withCommit(ctx), payload.data);
				} catch (error) {
					await audit("tool_failed", {
						tool_name: definition.name,
						phase: "commit",
						error_class: errorClass(error),
					});
					result = { status: "error", code: "internal" };
				}
			}
		}
		await recordActionResult(deps, confirmed.value.action_id, {
			status: result.status,
			code: result.code ?? null,
		});
		await audit("action_committed", {
			tool_name: confirmed.value.tool_name,
			status: result.status,
			code: result.code ?? null,
			confirmed_by: confirmed.value.confirmed_by,
		});
		return result;
	}
}
