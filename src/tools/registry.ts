import { z } from "zod";
import type { LlmToolSpec } from "../adapters/llm/port.js";
import {
	type ConfirmedAction,
	confirmAndRun,
} from "../services/action_commit.js";
import { recordAudit } from "../services/audit.js";
import { getCall } from "../services/calls.js";
import { upsertTaskForCall } from "../services/intake.js";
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

/** A commit that did not go through: spoken by code and followed up (K-02, H1, J2). */
const notCompleted = (code: string): ToolResult => ({
	status: "error",
	code,
	speak: fallbackOutcome("error"),
});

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

/** The only scopes a registry can have. */
const SCOPES: readonly unknown[] = Object.freeze(["public", "owner"]);

/** Set once, in the class's static block: whether a value is a genuine ToolRegistry instance. */
let hasRegistryBrand: (value: object) => boolean = () => false;
/** Set once, in the class's static block: a genuine registry's scope, from its private field. */
let privateScopeOf: (registry: ToolRegistry) => "public" | "owner";

/**
 * One registry per scope. Permissions are fixed at construction (T-01): a
 * definition of another scope, a tier that is invalid or does not match the
 * tool's commit (K-01), or a duplicate name makes the constructor throw.
 *
 * D-030 (SEC-8): the scope must be exactly the string "public" or "owner"; it is an own data
 * property that is neither writable nor configurable, and the tool table and specs live in
 * true private fields, so nothing outside the class can read, replace or extend them. The
 * instance itself is not frozen (tests spy on a method).
 */
export class ToolRegistry {
	declare readonly scope: "public" | "owner";
	readonly #scope: "public" | "owner";
	readonly #byName = new Map<string, AnyToolDefinition>();
	readonly #toolSpecs: readonly LlmToolSpec[];

	static {
		hasRegistryBrand = (value) => #byName in value;
		privateScopeOf = (registry) => registry.#scope;
	}

	constructor(
		scope: "public" | "owner",
		definitions: readonly AnyToolDefinition[],
	) {
		if (typeof scope !== "string" || !SCOPES.includes(scope))
			throw new ToolRegistryError(
				"a tool registry's scope must be public or owner",
			);
		this.#scope = scope;
		Object.defineProperty(this, "scope", {
			value: scope,
			enumerable: true,
			writable: false,
			configurable: false,
		});
		for (const original of definitions) {
			// H2: a frozen copy, so changing the original later changes nothing here.
			const definition = Object.freeze({ ...original });
			if (definition.scope !== scope) {
				throw new ToolRegistryError(
					`tool ${definition.name} has scope ${String(definition.scope)}, registry is ${scope}`,
				);
			}
			checkTier(definition);
			if (this.#byName.has(definition.name))
				throw new ToolRegistryError(`duplicate tool ${definition.name}`);
			this.#byName.set(definition.name, definition);
		}
		this.#toolSpecs = Object.freeze(
			[...this.#byName.values()].map((definition) => {
				const { $schema: _ignored, ...schema } = z.toJSONSchema(
					definition.args,
					{
						io: "input",
					},
				) as Record<string, unknown>;
				if (schema.type !== "object" || schema.additionalProperties !== false) {
					throw new ToolRegistryError(
						`tool ${definition.name} arguments must be a strict object`,
					);
				}
				return Object.freeze({
					name: definition.name,
					description: definition.description,
					input_schema: schema,
				});
			}),
		);
	}

	names(): string[] {
		return [...this.#byName.keys()];
	}

	/**
	 * Task 15 round 2 (ER-4): the tool writes something: tier 1 (it writes in `execute`), a
	 * `commit` (tier 2 and the committing tier-3 tools), or tier 4. Tier 0 and a tier-3 tool
	 * without `commit` only read. False for a name that is not registered.
	 */
	writes(name: string): boolean {
		const definition = this.#byName.get(name);
		if (definition === undefined) return false;
		return (
			definition.tier === 1 ||
			definition.tier === 4 ||
			definition.commit !== undefined
		);
	}

	namesAtTier(tier: ToolTier): string[] {
		return [...this.#byName.values()]
			.filter((definition) => definition.tier === tier)
			.map((definition) => definition.name);
	}

	specs(): LlmToolSpec[] {
		return this.#toolSpecs.map((spec) => ({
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
		const definition = this.#byName.get(name);
		if (definition === undefined) {
			// D-044: an unknown name is never stored, whatever its shape; only its length.
			await audit("tool_unknown", {
				attempted_name_length: String(name).length,
				scope: this.#scope,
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
				// Task 10: a tool gets call, deps and ledger only; nothing in it can commit.
				result = await definition.execute(bound, parsed.data);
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

	/**
	 * H-1: the caller ID every tool sees is the one stored (normalised) on the call
	 * row, never a value passed in by the session or the transport.
	 */
	private async bind(ctx: ToolContext): Promise<ToolContext | undefined> {
		const row = await getCall(ctx.deps, ctx.call.call_id);
		if (row === undefined) return undefined;
		return { ...ctx, call: { ...ctx.call, from_e164: row.fromE164 } };
	}

	/**
	 * K-06: confirms a pending action of this call and runs its tool's commit in one
	 * transaction (`confirmAndRun`). H1: a result that speaks `not_completed` is backed
	 * by an owner callback task written in that same transaction. Called only by code: the
	 * reply check (confirmation_flow.ts) and the keypad (keypad_flow.ts), each only for the
	 * awaited, heard read-back; no tool can reach it (task 10). A refusal is a bare code: no
	 * commit ran, so nothing is spoken, and the caller maps it to an event for the model.
	 */
	async confirmAndCommit(
		unbound: ToolContext,
		request: ConfirmRequest,
	): Promise<ToolResult> {
		const ctx = await this.bind(unbound);
		if (ctx === undefined) return { status: "refused", code: "not_found" };
		const call_id = ctx.call.call_id;
		const outcome = await confirmAndRun<ToolResult>(
			ctx.deps,
			{
				...request,
				call_id,
				...(ctx.call_ended === undefined ? {} : { ended: ctx.call_ended }),
			},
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
		return outcome.ok
			? outcome.value.value
			: { status: "refused", code: outcome.error.code };
	}

	/** The run inside the transaction: the tier, the stored payload, then the tool's commit. */
	private async commitConfirmed(
		ctx: ToolContext,
		action: ConfirmedAction,
	): Promise<ToolResult> {
		const definition = this.#byName.get(action.tool_name);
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

/** Captured at module load, so a later change to the class's `prototype` lookup changes nothing. */
const REGISTRY_PROTOTYPE: object = ToolRegistry.prototype;

/**
 * D-030 (SEC-8): the run-time control for the two worlds. Returns `registry` when it is a
 * genuine `ToolRegistry` (it carries the class's private fields: a plain object, a delegating
 * object, a Proxy, `Object.create` of the prototype or a registry from another copy of this
 * module has none), its prototype is exactly `ToolRegistry.prototype` (a subclass or a swapped
 * prototype is refused) and its scope, read from the private field, is exactly "public".
 * Otherwise throws a ToolRegistryError, synchronously. The checks read no property of the
 * value, so no getter or Proxy trap runs before the brand check has passed.
 */
export function requirePublicRegistry(registry: unknown): ToolRegistry {
	if (
		(typeof registry !== "object" && typeof registry !== "function") ||
		registry === null ||
		!hasRegistryBrand(registry)
	)
		throw new ToolRegistryError("not a genuine tool registry");
	const genuine = registry as ToolRegistry;
	if (Object.getPrototypeOf(genuine) !== REGISTRY_PROTOTYPE)
		throw new ToolRegistryError("not a genuine tool registry");
	if (privateScopeOf(genuine) !== "public")
		throw new ToolRegistryError(
			"the receptionist needs the public tool registry",
		);
	return genuine;
}
