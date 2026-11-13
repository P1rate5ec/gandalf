import { z } from "zod";
import type { LlmToolSpec } from "../adapters/llm/port.js";
import {
	type ConfirmedAction,
	confirmAndRun,
} from "../services/action_commit.js";
import { recordAudit } from "../services/audit.js";
import { getCall } from "../services/calls.js";
import { upsertTaskForCall } from "../services/intake.js";
import { declineByDtmf, latestProposed } from "../services/pending_actions.js";
import {
	claimInvocation,
	completeInvocation,
	IN_PROGRESS,
	type InvocationStatus,
	redactDeepCounting,
} from "../services/tool_invocations.js";
import {
	FOLLOW_UP_TASK_TITLE,
	fallbackOutcome,
	OUTCOME,
} from "./outcome_lines.js";
import type {
	ConfirmRequest,
	ToolContext,
	ToolResult,
	ToolStatus,
} from "./types.js";

export type {
	CallContext,
	ConfirmRequest,
	SessionEffect,
	ToolContext,
	ToolResult,
	ToolStatus,
} from "./types.js";

/** A tool's harm tier (K-01). The registry alone decides what each tier may do. */
export type ToolTier = 0 | 1 | 2 | 3 | 4;

/** The only tiers whose tools may define `commit` and `payload` (frozen, H2). */
export const COMMITTABLE_TIERS: readonly ToolTier[] = Object.freeze<ToolTier[]>(
	[2, 3],
);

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
		"The caller has not heard the read-back yet: wait until the caller has heard it and answered, then confirm.",
};

/** A commit that did not go through: spoken by code and followed up (K-02, H1, J2). */
const notCompleted = (code: string): ToolResult => ({
	status: "error",
	code,
	speak: fallbackOutcome("error"),
});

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

/**
 * K-01: a missing or unknown tier, or a commit the tier does not allow, throws.
 * Presence is `!== undefined`; whatever is present must be usable (H2).
 */
function checkTier(definition: AnyToolDefinition): void {
	const { name, tier } = definition;
	if (!Number.isInteger(tier) || tier < 0 || tier > 4)
		throw new ToolRegistryError(`tool ${name} has no valid tier`);
	const present =
		definition.commit !== undefined || definition.payload !== undefined;
	const usable =
		typeof definition.commit === "function" &&
		typeof definition.payload?.safeParse === "function";
	if (!COMMITTABLE_TIERS.includes(tier)) {
		if (present)
			throw new ToolRegistryError(`tier ${tier} tool ${name} cannot commit`);
	} else if (tier === 2 && !usable) {
		throw new ToolRegistryError(`tier 2 tool ${name} needs commit and payload`);
	} else if (tier === 3 && present && !usable) {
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
		for (const original of definitions) {
			// H2: a frozen copy, so changing the original later changes nothing here.
			const definition = Object.freeze({ ...original });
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

	/**
	 * K-06: confirms a pending action of this call and runs its tool's commit in one
	 * transaction (`confirmAndRun`). H1: a result that speaks `not_completed` is backed
	 * by an owner callback task written in that same transaction.
	 */
	async confirmAndCommit(
		unbound: ToolContext,
		request: ConfirmRequest,
	): Promise<ToolResult> {
		const ctx = await this.bind(unbound);
		if (ctx === undefined) return this.refusal("not_found");
		const call_id = ctx.call.call_id;
		const outcome = await confirmAndRun<ToolResult>(
			ctx.deps,
			{ ...request, call_id },
			(action, txDeps) =>
				this.commitConfirmed({ ...ctx, deps: txDeps }, action),
			() => notCompleted("internal"),
			async (result, action, txDeps) => {
				if (result.speak !== OUTCOME.not_completed) return;
				await upsertTaskForCall(txDeps, call_id, {
					kind: "callback",
					title: FOLLOW_UP_TASK_TITLE,
					body: `Tool: ${action.tool_name}. Outcome: ${result.status}/${result.code ?? "none"}. Call: ${call_id}.`,
					match: "kind_and_title",
					actor: "system",
				});
			},
		);
		return outcome.ok ? outcome.value.value : this.refusal(outcome.error.code);
	}

	/** The run inside the transaction: the tier, the stored payload, then the tool's commit. */
	private async commitConfirmed(
		ctx: ToolContext,
		action: ConfirmedAction,
	): Promise<ToolResult> {
		const definition = this.byName.get(action.tool_name);
		if (
			definition?.commit === undefined ||
			definition.payload === undefined ||
			!COMMITTABLE_TIERS.includes(definition.tier)
		)
			return notCompleted("not_committable");
		const payload = definition.payload.safeParse(action.payload);
		if (!payload.success) return notCompleted("invalid_payload");
		const result = await definition.commit(ctx, payload.data);
		// K-02: every commit outcome is announced by code, never left to the model.
		return result.speak === undefined
			? { ...result, speak: fallbackOutcome(result.status) }
			: result;
	}
}
