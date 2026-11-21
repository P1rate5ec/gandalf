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
	redactDeepCounting,
} from "../services/tool_invocations.js";
import {
	FOLLOW_UP_TASK_TITLE,
	fallbackOutcome,
	OUTCOME,
} from "./outcome_lines.js";
import {
	COMMITTABLE_TIERS,
	checkTier,
	errorClass,
	invocationStatus,
	type NonStringType,
	nonStringType,
	notCompleted,
	ToolRegistryError,
	type ToolTier,
} from "./registry_checks.js";
import { noteRefusedTier3, reduceTier3 } from "./registry_tier3.js";
import type {
	AnyToolDefinition,
	ConfirmRequest,
	ToolContext,
	ToolResult,
} from "./types.js";

export {
	COMMITTABLE_TIERS,
	type NonStringType,
	ToolRegistryError,
	type ToolTier,
} from "./registry_checks.js";
export {
	type AnyToolDefinition,
	type CallContext,
	type ConfirmRequest,
	defineTool,
	type SessionEffect,
	type ToolContext,
	type ToolDefinition,
	type ToolResult,
	type ToolStatus,
} from "./types.js";

const TOOL_CALL_ID = z.string().min(1).max(200);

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
	 * Task 15 round 2 (ER-4): the tool writes something: tier 1 (it writes in `execute`), tier 3
	 * (it records an owner task in `execute`, and the registry writes one if it did not: wave 3
	 * tasks 3a and 3b), a `commit` (tier 2), or tier 4. Only tier 0 reads alone. False for a name
	 * that is not registered.
	 */
	writes(name: string): boolean {
		const definition = this.#byName.get(name);
		if (definition === undefined) return false;
		return (
			definition.tier === 1 ||
			definition.tier === 3 ||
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

	/** SA-1: a name that is not a string, known by its type word only, is an unknown tool. */
	refuseNonStringName(
		ctx: ToolContext,
		name_type: NonStringType,
	): Promise<ToolResult> {
		return this.#refuseUnknown(ctx, { attempted_name_length: 0, name_type });
	}

	/** Runs one model tool call: scope, idempotency, validation, execution, storage, audit. */
	async execute(
		ctx: ToolContext,
		name: string,
		rawArgs: unknown,
		tool_call_id: string,
	): Promise<ToolResult> {
		const { deps, call } = ctx;
		// SA-1: only the type of a name that is not a string is read (the name is the model's).
		const name_type = nonStringType(name);
		if (name_type !== undefined)
			return this.refuseNonStringName(ctx, name_type);
		const definition = this.#byName.get(name);
		// D-044: an unknown name is never stored, whatever its shape; only its length.
		if (definition === undefined)
			return this.#refuseUnknown(ctx, { attempted_name_length: name.length });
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
			await this.#audit(ctx, "card_redacted", { count: redacted.redactions });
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
				const out: unknown = await definition.execute(bound, parsed.data);
				// T3-3: a result that is not an object is the tool's fault, answered as a throw.
				if (typeof out !== "object" || out === null)
					throw new TypeError("a tool resolved a result that is not an object");
				result = out as ToolResult;
			} catch (error) {
				await this.#audit(ctx, "tool_failed", {
					tool_name: name,
					error_class: errorClass(error),
				});
				result = { status: "error", code: "internal" };
			}
		}
		// K-01 (wave 3 task 3b): every tier-3 outcome, refused arguments and a throw included,
		// becomes the owner-task outcome BEFORE it is stored, audited or returned. It never throws
		// (T3-3): an owner task that cannot be written is the closed `notCompleted` failure.
		if (definition.tier === 3) result = await reduceTier3(bound, name, result);
		await completeInvocation(deps, claim.id, {
			status: invocationStatus(result.status),
			result: result as unknown as Record<string, unknown>,
		});
		await this.#audit(ctx, "tool_executed", {
			tool_name: name,
			status: result.status,
			code: result.code ?? null,
		});
		return result;
	}

	/** Review T3-4: a refused call of a tier-3 tool still gets its task (`noteRefusedTier3`). */
	async noteRefused(ctx: ToolContext, name: string): Promise<void> {
		if (this.#byName.get(name)?.tier !== 3) return;
		const bound = await this.bind(ctx);
		if (bound !== undefined) await noteRefusedTier3(bound, name);
	}

	/** The `tool_unknown` row (`data` plus the scope, nothing of the name) and the refusal. */
	async #refuseUnknown(
		ctx: ToolContext,
		data: Record<string, unknown>,
	): Promise<ToolResult> {
		await this.#audit(ctx, "tool_unknown", { ...data, scope: this.#scope });
		return { status: "refused", code: "unknown_tool" };
	}

	#audit(
		ctx: ToolContext,
		action: string,
		data: Record<string, unknown>,
	): Promise<void> {
		return recordAudit(ctx.deps.db, {
			actor_type: "receptionist",
			action,
			call_id: ctx.call.call_id,
			data,
			at: ctx.deps.clock.now(),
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
