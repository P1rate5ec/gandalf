import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { LlmToolSpec } from "../../adapters/llm/port.js";
import { judgeAct, judgeUrl } from "../../domain/computer_use/act_judge.js";
import { canonicalJson } from "../../domain/owner_agent/canonical.js";
import { decideGate } from "../../domain/owner_agent/effects.js";
import {
	cleanFenced,
	FENCE_NOTE,
	fenceUntrusted,
} from "../../domain/owner_agent/fence.js";
import { recordAudit } from "../../services/audit.js";
import type { ServiceDeps } from "../../services/deps.js";
import { claimApproved } from "../../services/owner/agent_approvals.js";
import {
	type Sha256Server,
	scrubArgs,
	scrubResult,
	sha256ArgFields,
	shownArgs,
	unconfirmedSha256,
} from "../../services/owner/sha256_fields.js";
import {
	CONTROL_ACTION,
	CONTROLLED,
	ComputerGrants,
	type GrantEnd,
	type GrantView,
} from "./computer_grants.js";
import type {
	AnyOwnerTool,
	ApprovalRecord,
	OwnerToolContext,
	OwnerToolResult,
	Recorded,
} from "./types.js";

/**
 * The owner registry, apart from the public ToolRegistry (a public registry cannot hold an
 * owner tool, and requirePublicRegistry refuses this class). It is the one place a tool runs
 * and the one place the gate is applied: a call whose effects are not all free starts only
 * after it claims an approved row for exactly its bytes, whoever calls `execute` and whatever
 * the model says. One exception, the owner's ruling of 2026-11-24: an act on the computer that
 * the judge finds plain runs under the task's one approved `computer_task` (executeUnderGrant).
 */
export class OwnerRegistryError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "OwnerRegistryError";
	}
}

export interface PreparedCall {
	readonly name: string;
	readonly gate: "run" | "approve";
	/** The exact bytes an approval is for. */
	readonly payload_text: string;
	readonly summary: string;
	/** Safe to run again after a restart cut it off. */
	readonly repeatable: boolean;
}

export type Prepared =
	| { readonly ok: true; readonly call: PreparedCall }
	| { readonly ok: false; readonly result: OwnerToolResult };

interface Held {
	readonly definition: AnyOwnerTool;
	readonly args: unknown;
	/** Hash fields that skipped the scrub: the server confirms them before they are shown. */
	readonly exempt: readonly string[];
}

const refused = (code: string, data?: Record<string, unknown>) => ({
	ok: false as const,
	result: {
		status: "refused" as const,
		code,
		...(data === undefined ? {} : { data }),
	},
});

const REPEATABLE: ReadonlySet<string> = new Set(["read", "orchestrate"]);
const MAX_RESULT = 40_000;

export class OwnerToolRegistry {
	readonly #tools = new Map<string, AnyOwnerTool>();
	readonly #hashFields = new Map<string, readonly string[]>();
	readonly #specs = new Map<string, LlmToolSpec>();
	/** Only calls this registry prepared can run: a hand-made object is refused. */
	readonly #prepared = new WeakMap<PreparedCall, Held>();
	readonly #grants = new ComputerGrants();

	constructor(definitions: readonly AnyOwnerTool[]) {
		for (const original of definitions) {
			const definition = Object.freeze({ ...original });
			const { name } = definition;
			if (definition.scope !== "owner")
				throw new OwnerRegistryError(`tool ${name} is not an owner tool`);
			if (!/^[a-z][a-z0-9_]{2,40}$/.test(name) || this.#tools.has(name))
				throw new OwnerRegistryError(`bad or duplicate tool name ${name}`);
			for (const part of ["effects", "summary", "execute"] as const)
				if (typeof definition[part] !== "function")
					throw new OwnerRegistryError(`tool ${name} has no ${part}`);
			const { $schema: _ignored, ...schema } = z.toJSONSchema(definition.args, {
				io: "input",
			}) as Record<string, unknown>;
			if (schema.type !== "object" || schema.additionalProperties !== false)
				throw new OwnerRegistryError(
					`tool ${name} arguments must be a strict object`,
				);
			if (
				definition.record !== undefined &&
				typeof definition.record !== "function"
			)
				throw new OwnerRegistryError(`tool ${name} has a bad record`);
			const hashFields = sha256ArgFields(definition.args);
			if (
				hashFields.length > 0 &&
				typeof definition.sha256?.server !== "function"
			)
				throw new OwnerRegistryError(
					`tool ${name} has hash arguments and no server hash`,
				);
			this.#hashFields.set(name, hashFields);
			this.#tools.set(name, definition);
			this.#specs.set(
				name,
				Object.freeze({
					name,
					description: definition.description,
					input_schema: schema,
				}),
			);
		}
	}

	names(): string[] {
		return [...this.#tools.keys()];
	}

	/** Specs of the allowed tools that exist; a name that is not here is dropped. */
	specs(allowed: readonly string[]): LlmToolSpec[] {
		return allowed.flatMap((name) => {
			const spec = this.#specs.get(name);
			return spec === undefined
				? []
				: [{ ...spec, input_schema: structuredClone(spec.input_schema) }];
		});
	}

	/** Validates one model call and decides its gate. Runs nothing. */
	prepare(
		allowed: readonly string[],
		name: unknown,
		rawArgs: unknown,
	): Prepared {
		if (typeof name !== "string" || !allowed.includes(name))
			return refused("unknown_tool");
		const definition = this.#tools.get(name);
		if (definition === undefined) return refused("unknown_tool");
		// Card numbers and token shapes go before anything else sees the arguments; a declared
		// SHA-256 only waits to be compared with the server's (sha256_fields.ts).
		const { args, exempt } = scrubArgs(
			rawArgs ?? {},
			this.#hashFields.get(name) ?? [],
		);
		const parsed = definition.args.safeParse(args);
		if (!parsed.success)
			return refused("invalid_arguments", {
				issues: parsed.error.issues.slice(0, 10).map((issue) => ({
					path: issue.path.map(String).join("."),
					message: issue.message,
				})),
			});
		const no = definition.refuse?.(parsed.data);
		if (no !== undefined) return refused(no);
		const effects = definition.effects(parsed.data);
		// Until the server confirms an exempt hash, what is made to be shown holds it scrubbed.
		const shown = shownArgs(parsed.data, exempt);
		const call: PreparedCall = Object.freeze({
			name,
			gate: decideGate(effects),
			payload_text: canonicalJson(shown),
			summary: definition.summary(shown),
			repeatable: effects.every((effect) => REPEATABLE.has(effect)),
		});
		this.#prepared.set(call, { definition, args: parsed.data, exempt });
		return { ok: true, call };
	}

	/**
	 * The call with what it is about read into its bytes: what the owner is asked to approve. A
	 * call whose record cannot be read, or says otherwise than its arguments, is refused unasked.
	 */
	async bind(ctx: OwnerToolContext, call: PreparedCall): Promise<Prepared> {
		const held = this.#prepared.get(call);
		if (held === undefined) return refused("not_prepared");
		const read = await this.#read(ctx, held);
		if (!read.ok) return read;
		const { definition, args } = held;
		const bound: PreparedCall = Object.freeze({
			...call,
			payload_text: read.payload_text,
			summary: definition.summary(args, read.record),
		});
		this.#prepared.set(bound, held);
		return { ok: true, call: bound };
	}

	async #read(
		ctx: OwnerToolContext,
		{ definition, args, exempt }: Held,
	): Promise<
		| { ok: true; payload_text: string; record: ApprovalRecord | undefined }
		| { ok: false; result: OwnerToolResult }
	> {
		const unconfirmed = await this.#confirm(ctx, { definition, args, exempt });
		if (unconfirmed !== undefined) return { ok: false, result: unconfirmed };
		const gated = decideGate(definition.effects(args)) !== "run";
		if (definition.record === undefined || !gated)
			return { ok: true, payload_text: canonicalJson(args), record: undefined };
		let read: Recorded;
		try {
			read = await definition.record(ctx, args);
		} catch (error) {
			if (ctx.signal.aborted) throw error;
			const name = error instanceof Error ? error.name : "";
			const code = (error as { code?: unknown } | null)?.code;
			return {
				ok: false,
				result: {
					status: "error",
					code:
						name === "WorkspaceError" && typeof code === "string"
							? code
							: "internal",
				},
			};
		}
		if (!read.ok) return read;
		const stated = args as Record<string, unknown>;
		for (const [name, value] of Object.entries(read.record))
			if (
				Object.hasOwn(stated, name) &&
				canonicalJson(stated[name]) !== canonicalJson(value)
			)
				return refused("changed", {
					message: `The record does not say that now (${name}). Read it again.`,
				});
		return {
			ok: true,
			payload_text: canonicalJson({ ...stated, ...read.record }),
			record: read.record,
		};
	}

	/**
	 * Each hash that skipped the scrub against the server's own (sha256_fields.ts). A refusal if
	 * one differs or cannot be read; the stated value is in none of it.
	 */
	async #confirm(
		ctx: OwnerToolContext,
		{ definition, args, exempt }: Held,
	): Promise<OwnerToolResult | undefined> {
		if (exempt.length === 0) return undefined;
		const server = definition.sha256?.server;
		let now: Sha256Server = {};
		if (server !== undefined)
			try {
				now = await server(ctx, args);
			} catch (error) {
				if (ctx.signal.aborted) throw error;
				return { status: "error", code: "internal" };
			}
		const field = unconfirmedSha256(args, exempt, now);
		if (field === undefined) return undefined;
		return (
			definition.sha256?.changed ?? {
				status: "refused",
				code: "changed",
				data: {
					message: `The record does not say that now (${field}). Read it again.`,
				},
			}
		);
	}

	/** Runs a prepared call. A gated one must claim its approval first, or it is refused. */
	async execute(
		ctx: OwnerToolContext,
		call: PreparedCall,
		approval_id?: string,
	): Promise<OwnerToolResult> {
		const held = this.#prepared.get(call);
		if (held === undefined) return { status: "refused", code: "not_prepared" };
		const { definition, args } = held;
		// Decided again here, from the arguments that will run.
		let record: ApprovalRecord | undefined;
		if (decideGate(definition.effects(args)) === "run") {
			const unconfirmed = await this.#confirm(ctx, held);
			if (unconfirmed !== undefined) return unconfirmed;
		} else {
			if (approval_id === undefined)
				return { status: "refused", code: "needs_approval" };
			// Read again: a yes covers what was read out and nothing that came after it.
			const read = await this.#read(ctx, held);
			if (!read.ok) return read.result;
			record = read.record;
			const claimed = await claimApproved(ctx.deps, {
				approval_id,
				run_id: ctx.run_id,
				action: definition.name,
				payload_text: read.payload_text,
			});
			if (!claimed.ok)
				return {
					status: "refused",
					code:
						claimed.code === "mismatch" && record !== undefined
							? "changed"
							: claimed.code,
				};
		}
		return this.#run(ctx, held, { approval_id: approval_id ?? null }, record);
	}

	/** Whether the task's one yes can cover this call at all. */
	canControl(ctx: OwnerToolContext, call: PreparedCall): boolean {
		const held = this.#prepared.get(call);
		return (
			held !== undefined &&
			CONTROLLED.has(held.definition.name) &&
			held.definition
				.effects(held.args)
				.every((effect) => ["computer_input", "network"].includes(effect)) &&
			(ctx.computer?.kind === "mac" || ctx.computer?.kind === "browser")
		);
	}

	/**
	 * Runs a controlled call under the task's live grant, if the judge finds the act plain at
	 * the moment the driver is about to do it. `no_grant`, or `ask_<class>`: nothing was done.
	 */
	async executeUnderGrant(
		ctx: OwnerToolContext,
		call: PreparedCall,
	): Promise<OwnerToolResult> {
		const held = this.#prepared.get(call);
		if (held === undefined || !this.canControl(ctx, call))
			return { status: "refused", code: "not_prepared" };
		const now = () => ctx.deps.clock.now().getTime();
		const { task_id } = ctx;
		const refuse = (): string | undefined => {
			if (ctx.computerKilled?.() === true) {
				this.#grants.endAll("killed");
				return "killed";
			}
			return ctx.signal.aborted
				? "no_grant"
				: this.#grants.refuse(task_id, now());
		};
		const no = refuse();
		const grant = this.#grants.live(task_id, now());
		if (no !== undefined || grant === undefined) {
			await this.auditEndedControl(ctx.deps);
			return { status: "refused", code: no ?? "no_grant" };
		}
		await recordAudit(ctx.deps.db, {
			actor_type: "owner",
			actor_id: `agent:${ctx.run_id}`,
			action: "owner_computer_act",
			entity_type: "owner_agent_task",
			entity_id: task_id,
			data: {
				tool: held.definition.name,
				grant_id: grant.id,
				call: ctx.call_key,
			},
			at: ctx.deps.clock.now(),
		});
		const result = await this.#run(
			{
				...ctx,
				actGuard: (action, scene, url) => {
					// Everything again: time passed, and the owner may have stopped it.
					const late = refuse();
					if (late !== undefined) return late;
					const verdict =
						url === undefined ? judgeAct(action, scene) : judgeUrl(url);
					if (verdict !== "routine") return `ask_${verdict}`;
					this.#grants.count(task_id, now());
					return undefined;
				},
			},
			held,
			{ approval_id: null, grant_id: grant.id },
		);
		await this.auditEndedControl(ctx.deps);
		return result;
	}

	/** Opens the task's grant by claiming the owner's yes, once; or says why not. */
	async openControl(
		ctx: OwnerToolContext,
		approval_id: string,
		payload_text: string,
	): Promise<OwnerToolResult | undefined> {
		if (ctx.computerKilled?.() === true)
			return { status: "refused", code: "killed" };
		const claimed = await claimApproved(ctx.deps, {
			approval_id,
			run_id: ctx.run_id,
			action: CONTROL_ACTION,
			payload_text,
		});
		if (!claimed.ok) return { status: "refused", code: claimed.code };
		await recordAudit(ctx.deps.db, {
			actor_type: "owner",
			action: "owner_computer_grant_opened",
			entity_type: "owner_agent_task",
			entity_id: ctx.task_id,
			data: { grant_id: approval_id },
			at: ctx.deps.clock.now(),
		});
		// Stopped while this was written: no grant.
		if (ctx.signal.aborted || this.#grants.declined(ctx.task_id))
			return { status: "refused", code: "no_grant" };
		this.#grants.open(ctx.task_id, approval_id, ctx.deps.clock.now().getTime());
		return undefined;
	}

	nextControlKey(): string {
		return this.#grants.nextKey();
	}
	declineControl(task_id: string): void {
		this.#grants.decline(task_id);
	}
	controlDeclined(task_id: string): boolean {
		return this.#grants.declined(task_id);
	}
	/** The owner stopped the task: its grant ends now, and it gets no other. */
	stopControl(task_id: string): void {
		this.#grants.decline(task_id);
		this.#grants.end(task_id, "stopped");
	}
	/** Ends one task's grant at once, or every one. */
	endControl(task_id: string | undefined, why: GrantEnd): void {
		if (task_id === undefined) this.#grants.endAll(why);
		else this.#grants.end(task_id, why);
	}
	forgetControl(task_id: string): void {
		this.#grants.end(task_id, "task_ended");
		this.#grants.forget(task_id);
	}
	control(now: Date): GrantView[] {
		return this.#grants.list(now.getTime());
	}
	async auditEndedControl(deps: ServiceDeps): Promise<void> {
		for (const { task_id, grant_id, why } of this.#grants.takeEnded())
			await recordAudit(deps.db, {
				actor_type: "owner",
				action: "owner_computer_grant_ended",
				entity_type: "owner_agent_task",
				entity_id: task_id,
				data: { grant_id, why },
				at: deps.clock.now(),
			});
	}

	async #run(
		ctx: OwnerToolContext,
		{ definition, args }: Held,
		under: Readonly<Record<string, string | null>>,
		record?: ApprovalRecord,
	): Promise<OwnerToolResult> {
		let result: OwnerToolResult;
		try {
			result = await definition.execute(ctx, args, record);
		} catch (error) {
			// The task was stopped or the runner is closing: the runner decides, not the model.
			if (ctx.signal.aborted) throw error;
			const code = (error as { code?: unknown } | null)?.code;
			result = {
				status: "error",
				code:
					error instanceof Error &&
					["WorkspaceError", "SkillError"].includes(error.name) &&
					typeof code === "string"
						? code
						: "internal",
			};
		}
		await recordAudit(ctx.deps.db, {
			actor_type: "owner",
			actor_id: `agent:${ctx.run_id}`,
			action: "owner_tool_executed",
			entity_type: "owner_agent_task",
			entity_id: ctx.task_id,
			data: {
				tool: definition.name,
				status: result.status,
				code: result.code ?? null,
				...under,
			},
			at: ctx.deps.clock.now(),
		});
		return result;
	}
}

/**
 * The result as the model reads it: code's own fields, then every piece of outside text inside
 * a fence with a fresh random nonce, and one line saying the fence is data.
 */
export function renderResult(result: OwnerToolResult): string {
	// The fence drops control and invisible characters; dropped before the scrub, none of them
	// can keep two halves of a card apart through it and then join them.
	const { status, code, data, untrusted } = scrubResult({
		...result,
		...(result.untrusted === undefined
			? {}
			: {
					untrusted: result.untrusted.map((item) => ({
						...item,
						text: cleanFenced(item.text),
					})),
				}),
	});
	const head = JSON.stringify({
		status,
		...(code === undefined ? {} : { code }),
		...(data === undefined ? {} : { data }),
	});
	const blocks = (untrusted ?? []).map((item) =>
		fenceUntrusted({ ...item, nonce: randomBytes(12).toString("hex") }),
	);
	const text =
		blocks.length === 0 ? head : [head, FENCE_NOTE, ...blocks].join("\n");
	return text.length <= MAX_RESULT ? text : cutResult(head, blocks);
}

/** Over the cap: whole fences only, so none is left open. */
function cutResult(head: string, blocks: readonly string[]): string {
	const kept: string[] = [];
	let size = head.length + FENCE_NOTE.length;
	for (const block of blocks) {
		size += block.length + 1;
		if (size > MAX_RESULT) break;
		kept.push(block);
	}
	return [
		head.slice(0, MAX_RESULT),
		FENCE_NOTE,
		...kept,
		`[${blocks.length - kept.length} more not shown]`,
	].join("\n");
}
