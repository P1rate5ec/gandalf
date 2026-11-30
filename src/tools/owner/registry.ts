import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { LlmToolSpec } from "../../adapters/llm/port.js";
import type {
	ActScene,
	ActVerdict,
} from "../../domain/computer_use/act_judge.js";
import {
	barDestination,
	exactHost,
	forwardsElsewhere,
	inAddressBar,
	judgeActOn,
	judgeOpen,
	linkTargets,
	onList,
	pageOf,
	submitsTyped,
	typedBy,
} from "../../domain/computer_use/act_judge.js";
import type { ComputerAction } from "../../domain/computer_use/policy.js";
import {
	CONTACT_SOURCE,
	contactValues,
	FRAGMENT,
	findPrivate,
	normal,
	PrivateReads,
} from "../../domain/computer_use/private_text.js";
import { canonicalJson } from "../../domain/owner_agent/canonical.js";
import { decideGate } from "../../domain/owner_agent/effects.js";
import { FENCE_NOTE, fenceUntrusted } from "../../domain/owner_agent/fence.js";
import { normalizeSpokenText } from "../../domain/safety/index.js";
import { recordAudit } from "../../services/audit.js";
import type { ServiceDeps } from "../../services/deps.js";
import { claimApproved } from "../../services/owner/agent_approvals.js";
import { scrub } from "../../services/owner/agent_redact.js";
import {
	listSteps,
	MAX_LISTED_STEPS,
} from "../../services/owner/agent_runs.js";
import { getTask } from "../../services/owner/agent_tasks.js";
import { storedContactValues } from "../../services/owner/private_values.js";
import {
	CONTROL_ACTION,
	CONTROLLED,
	ComputerGrants,
	type GrantEnd,
	type GrantView,
	type Typed,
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
	readonly #specs = new Map<string, LlmToolSpec>();
	/** Only calls this registry prepared can run: a hand-made object is refused. */
	readonly #prepared = new WeakMap<PreparedCall, Held>();
	readonly #grants = new ComputerGrants();
	/** D-134: the fixed hosts a page opens on under the grant without a per-act yes. */
	readonly #hosts: readonly string[];
	/**
	 * D-134 (2): what each task read from the owner's private data while it runs in this process,
	 * first filled from the task's stored tool results (a restart or another process ran it
	 * before), then from every result this registry returns. Per task, not per grant: the reads
	 * come before the grant opens, and outlive one that ends.
	 */
	readonly #reads = new Map<string, Promise<PrivateReads>>();
	/** D-134 (2): the last few normal characters typed in each place (page, bar or app), per task. */
	readonly #tails = new Map<string, Map<string, string>>();

	constructor(
		definitions: readonly AnyOwnerTool[],
		options: { readonly allowed_hosts?: readonly string[] } = {},
	) {
		this.#hosts = Object.freeze([...(options.allowed_hosts ?? [])]);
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
		// Card numbers and token shapes go before anything else sees the arguments.
		const clean = scrub(rawArgs ?? {});
		const given = typedAsGiven(name, rawArgs, clean);
		const parsed = definition.args.safeParse(given);
		if (!parsed.success)
			return refused("invalid_arguments", {
				issues: parsed.error.issues.slice(0, 10).map((issue) => ({
					path: issue.path.map(String).join("."),
					message: issue.message,
				})),
			});
		// Text typed as given is refused as its scrubbed form would be, too.
		const scrubbed =
			given === clean ? parsed : definition.args.safeParse(clean);
		if (!scrubbed.success) return refused("invalid_arguments");
		const no =
			definition.refuse?.(parsed.data) ?? definition.refuse?.(scrubbed.data);
		if (no !== undefined) return refused(no);
		const effects = definition.effects(parsed.data);
		const call: PreparedCall = Object.freeze({
			name,
			gate: decideGate(effects),
			payload_text: canonicalJson(parsed.data),
			summary: definition.summary(parsed.data),
			repeatable: effects.every((effect) => REPEATABLE.has(effect)),
		});
		this.#prepared.set(call, { definition, args: parsed.data });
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
		{ definition, args }: Held,
	): Promise<
		| { ok: true; payload_text: string; record: ApprovalRecord | undefined }
		| { ok: false; result: OwnerToolResult }
	> {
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
		if (decideGate(definition.effects(args)) !== "run") {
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
		if (approval_id === undefined)
			return this.#run(ctx, held, { approval_id: null }, record);
		const watched = this.#approvedUnderGrant(ctx, held);
		const result = await this.#run(watched.ctx, held, { approval_id }, record);
		watched.after(result);
		return result;
	}

	/**
	 * D-134: an act the owner approved exactly, in a task whose grant is live. A page he approved
	 * opening makes its exact host plain for the rest of this grant, once it opened; what this
	 * act types is remembered like any act under the grant; and once it submitted a page's typed
	 * text that his ask showed him, that text is no longer held against the page.
	 */
	#approvedUnderGrant(
		ctx: OwnerToolContext,
		held: Held,
	): { ctx: OwnerToolContext; after: (result: OwnerToolResult) => void } {
		const { task_id, call_key } = ctx;
		const none = { ctx, after: () => undefined };
		if (!CONTROLLED.has(held.definition.name)) return none;
		if (
			this.#grants.live(task_id, ctx.deps.clock.now().getTime()) === undefined
		) {
			if (held.definition.name !== "computer_act") return none;
			// No grant: what an approved act types still joins what the next act is judged with.
			const { actGuard } = ctx;
			return {
				ctx: {
					...ctx,
					actGuard: (action, scene, url) => {
						const no =
							actGuard?.(action, scene, url) ??
							(ctx.computerKilled?.() === true ? "killed" : undefined);
						if (no === undefined && url === undefined)
							this.#noteTyped(task_id, action, scene);
						return no;
					},
				},
				after: () => undefined,
			};
		}
		if (held.definition.name === "browser_open") {
			const { url } = held.args as { readonly url?: unknown };
			const host = typeof url === "string" ? exactHost(url) : undefined;
			return {
				ctx,
				// Only an open that went through approves its host: a failed one approves nothing.
				after: (result) => {
					if (host !== undefined && result.status === "ok")
						this.#grants.approveHost(
							task_id,
							host,
							ctx.deps.clock.now().getTime(),
						);
				},
			};
		}
		const { actGuard } = ctx;
		return {
			ctx: {
				...ctx,
				actGuard: (action, scene, url) => {
					const no =
						actGuard?.(action, scene, url) ??
						(ctx.computerKilled?.() === true ? "killed" : undefined);
					if (no === undefined && url === undefined) {
						// Only what the ask showed leaves the memory; what came after it stays.
						const shown = submitsTyped(action, scene)
							? this.#grants.approvedShown(task_id, call_key)
							: undefined;
						// This act's own text was in the ask that showed that place, and is approved.
						this.#remember(task_id, action, scene, shown);
					}
					return no;
				},
			},
			after: () => undefined,
		};
	}

	/**
	 * What this act types into a field, kept under the grant: with the page (its origin), or, in
	 * the browser's own address bar, with the bar.
	 */
	#remember(
		task_id: string,
		action: ComputerAction,
		scene: ActScene,
		approved?: string,
	): void {
		this.#noteTyped(task_id, action, scene);
		const key = inAddressBar(scene) ? ADDRESS_BAR : pageOf(scene)?.key;
		const text = typedBy(action, scene);
		if (key !== undefined && text !== undefined && key !== approved)
			this.#grants.remember(task_id, key, text);
	}

	/** The text this act types, in normal form, kept as the tail of what was typed in its place. */
	#noteTyped(task_id: string, action: ComputerAction, scene: ActScene): void {
		const fresh = normal(typedText(action, scene));
		if (fresh === "") return;
		const tails = this.#tails.get(task_id) ?? new Map<string, string>();
		this.#tails.set(task_id, tails);
		const place = placeOf(scene);
		tails.set(
			place,
			`${tails.get(place) ?? ""}${fresh}`.slice(-(FRAGMENT - 1)),
		);
	}

	/** What the task read, filled from its stored results the first time this process needs it. */
	#readsOf(ctx: OwnerToolContext): Promise<PrivateReads> {
		const had = this.#reads.get(ctx.task_id);
		if (had !== undefined) return had;
		const made = storedReads(
			ctx.deps,
			ctx.task_id,
			ctx.computer?.kind === "browser",
		);
		this.#reads.set(ctx.task_id, made);
		return made;
	}

	/** The task's reads and the stored contact values; contacts undefined if not whole. */
	async #privateCheck(ctx: OwnerToolContext): Promise<PrivateCheck> {
		const reads = await this.#readsOf(ctx);
		try {
			const stored = await storedContactValues(ctx.deps);
			return {
				reads,
				...(stored.whole ? { contacts: contactValues(stored) } : {}),
			};
		} catch (error) {
			if (ctx.signal.aborted) throw error;
			return { reads };
		}
	}

	/**
	 * D-134 (2): whether this act types text that matches the owner's private data (what the task
	 * read, or a stored contact's phone or email), and if so the ask's words: the text, the field
	 * and where it goes. Anything that cannot be checked counts as private.
	 */
	#typedPrivate(
		task_id: string,
		action: ComputerAction,
		scene: ActScene,
		check: PrivateCheck | undefined,
	): string | undefined {
		const text = typedText(action, scene);
		const fresh = normal(text);
		if (fresh === "") return undefined;
		const tail = this.#tails.get(task_id)?.get(placeOf(scene)) ?? "";
		const source =
			check === undefined ||
			check.contacts === undefined ||
			check.reads.unknown !== undefined
				? UNCHECKED
				: findPrivate(`${tail}${fresh}`, tail.length, check.reads.request, [
						check.reads.values(),
						check.contacts,
					]);
		return source === undefined ? undefined : aboutPrivate(text, scene, source);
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
		// D-134 (2): what typed text is checked against, read before the act (the guard cannot wait).
		const check = typesText(held) ? await this.#privateCheck(ctx) : undefined;
		let shown: string | undefined;
		const result = await this.#run(
			{
				...ctx,
				actGuard: (action, scene, url) => {
					// Everything again: time passed, and the owner may have stopped it.
					const late = refuse();
					if (late !== undefined) return late;
					const judged = this.#judgeUnderGrant(ctx, action, scene, url);
					const privately =
						url === undefined
							? this.#typedPrivate(task_id, action, scene, check)
							: undefined;
					if (judged.verdict !== "routine" || privately !== undefined) {
						shown = [judged.shown, privately]
							.filter((said) => said !== undefined)
							.join("; ");
						return `ask_${judged.verdict === "routine" ? PRIVATE_VERDICT : judged.verdict}`;
					}
					this.#grants.count(task_id, now());
					if (url === undefined) this.#remember(task_id, action, scene);
					return undefined;
				},
			},
			held,
			{ approval_id: null, grant_id: grant.id },
		);
		await this.auditEndedControl(ctx.deps);
		// What the exact ask must show: code's words about the page and what was typed on it.
		return shown !== undefined && /^ask_/.test(result.code ?? "")
			? { ...result, data: { ...result.data, shown } }
			: result;
	}

	/**
	 * D-134: one act under the grant, knowing the list (the fixed hosts and the ones the owner
	 * approved in this grant) and what was typed on the page. Off the list, an act that can
	 * submit typed text is asked, and the ask shows the host, how much was typed and what of it
	 * is kept; a link is named by where it goes, the address bar by where its text goes.
	 */
	#judgeUnderGrant(
		ctx: OwnerToolContext,
		action: ComputerAction,
		scene: ActScene,
		url: string | undefined,
	): { verdict: ActVerdict; shown?: string } {
		const { task_id } = ctx;
		const hosts = [
			...this.#hosts,
			...this.#grants.approvedHosts(task_id, ctx.deps.clock.now().getTime()),
		];
		if (url !== undefined) {
			const verdict = judgeOpen(url, hosts);
			return verdict === "routine"
				? { verdict }
				: { verdict, shown: aboutOpen(url, hosts, true) };
		}
		let verdict = judgeActOn(action, scene, hosts);
		const said = linkTargets(action, scene).flatMap((target) =>
			judgeOpen(target, hosts) === "routine"
				? []
				: [`the link goes ${aboutOpen(target, hosts, false)}`],
		);
		const now = typedBy(action, scene) ?? "";
		// Keys in the browser's own bar go where its text names; a click still acts on the page.
		if (
			inAddressBar(scene) &&
			(action.name === "type" || action.name === "key")
		) {
			const kept = this.#grants.typedOn(task_id, ADDRESS_BAR);
			if (verdict === "routine") return { verdict };
			const text = `${kept?.text ?? ""}${now}`;
			const to = barDestination(text);
			if ((kept?.total ?? 0) > 0 || now !== "")
				this.#grants.showed(task_id, ctx.call_key, ADDRESS_BAR);
			said.unshift(
				to === undefined
					? `in the browser's address bar, where words go to its search engine${text.trim() === "" ? "" : `, with ${describeTyped(kept, now)}`}`
					: `in the browser's address bar, going ${aboutOpen(to, hosts, false)}, with ${describeTyped(kept, now)}`,
			);
			return { verdict, shown: said.join("; ") };
		}
		const page = pageOf(scene);
		if (page === undefined || onList(scene.front.url, hosts))
			return said.length === 0
				? { verdict }
				: { verdict, shown: said.join("; ") };
		const kept = this.#grants.typedOn(task_id, page.key);
		// Any typing at all, blank or not, cut or not: a later submit is asked.
		const typed = (kept?.total ?? 0) > 0 || now !== "";
		if (verdict === "routine" && typed && submitsTyped(action, scene))
			verdict = "send";
		if (verdict === "routine") return { verdict };
		// The host first: a long text is cut, the place it goes never.
		if (!typed)
			said.unshift(`on ${visible(page.host)}, a host not on the list`);
		else {
			this.#grants.showed(task_id, ctx.call_key, page.key);
			said.unshift(
				`on ${visible(page.host)}, a host not on the list, with ${describeTyped(kept, now)}`,
			);
		}
		return { verdict, shown: said.join("; ") };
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
		// Read again from the stored steps if the task runs here again.
		this.#reads.delete(task_id);
		this.#tails.delete(task_id);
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
		// D-134 (2): what the task read is remembered before the model sees it.
		if (holdsReads(definition.name, result))
			(await this.#readsOf(ctx)).addResult(
				definition.name,
				result,
				ctx.computer?.kind === "browser",
			);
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

/** The address bar's typed text is kept under this key, apart from every page's origin. */
const ADDRESS_BAR = "bar:";
/** How much of the typed text the owner is shown, at most. */
const SHOWN_CHARS = 120;
/** How much of a field's or an app's name the owner is shown, at most. */
const SHOWN_NAME = 80;
/** The ask class for typed private text: `ask_private`, worded by PRIVATE_WORDS. */
const PRIVATE_VERDICT = "private";
/** The task's reads or the stored contacts could not all be checked: every typed text asks. */
const UNCHECKED = "unchecked";

/** Results whose outside text is the owner's data: not an act's own report of what it did. */
const holdsReads = (tool: string, result: OwnerToolResult): boolean =>
	tool !== "computer_act" && (result.untrusted?.length ?? 0) > 0;

interface PrivateCheck {
	readonly reads: PrivateReads;
	readonly contacts?: ReadonlyMap<string, string>;
}

/**
 * computer_act's text is typed as the model gave it, so that the bidi, zero-width and other
 * invisible characters in it are typed, and shown to the owner as [U+XXXX], rather than silently
 * dropped. Only when the card and secret scrub found nothing in it (it then only dropped those
 * characters and folded the spelling); anything redacted, or anything else unexpected, and the
 * scrubbed arguments are used, as for every other tool. NUL is never kept.
 */
function typedAsGiven(name: string, raw: unknown, clean: unknown): unknown {
	if (name !== "computer_act" || !isRecord(raw) || !isRecord(clean))
		return clean;
	const { text } = raw;
	if (typeof text !== "string" || typeof clean.text !== "string") return clean;
	const kept = text.replaceAll("\u0000", "");
	if (clean.text !== normalizeSpokenText(text).replaceAll("\u0000", ""))
		return clean;
	return kept === clean.text ? clean : { ...clean, text: kept };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** A call that may type: computer_act's type or key. */
function typesText({ definition, args }: Held): boolean {
	const { name } = (args ?? {}) as { readonly name?: unknown };
	return (
		definition.name === "computer_act" && (name === "type" || name === "key")
	);
}

/** The text an act types: into a text field, or as typed text wherever the keyboard is. */
function typedText(action: ComputerAction, scene: ActScene): string {
	return (
		typedBy(action, scene) ??
		(action.name === "type" ? (action.text ?? "") : "")
	);
}

/** Where typed text lands, for its tail: the browser's bar, a page's origin, or the app. */
function placeOf(scene: ActScene): string {
	if (inAddressBar(scene)) return `${ADDRESS_BAR}${scene.front.bundle}`;
	return pageOf(scene)?.key ?? `app:${scene.front.bundle}`;
}

/** The task's reads as stored in its steps. Never fails: what cannot be read makes it unknown. */
async function storedReads(
	deps: ServiceDeps,
	task_id: string,
	browser: boolean,
): Promise<PrivateReads> {
	const reads = new PrivateReads();
	try {
		reads.request = normal((await getTask(deps, task_id))?.request ?? "");
	} catch {
		// No request: nothing typed is excused as the owner's own words.
	}
	try {
		const steps = await listSteps(deps, task_id);
		if (steps.length >= MAX_LISTED_STEPS) reads.markUnknown("too_many_steps");
		for (const step of steps)
			if (step.kind === "tool_result" && step.tool_name !== "computer_act")
				reads.addResult(step.tool_name ?? "unknown", step.result, browser);
	} catch {
		reads.markUnknown("unreadable");
	}
	return reads;
}

const ROLE_WORDS: Readonly<Record<string, string>> = {
	AXTextField: "text field",
	AXTextArea: "text area",
	AXSearchField: "search field",
	AXComboBox: "combo box",
};

/**
 * The ask's words for typed private text: the text (whole when short; the exact text is the
 * approved bytes), the field by its label, where it goes (the page's host, the browser's bar or
 * the app), and what it matches, by the tool and source code named, never by a private value.
 */
function aboutPrivate(text: string, scene: ActScene, source: string): string {
	const chars = [...visible(text)];
	const typed =
		chars.length <= SHOWN_CHARS
			? JSON.stringify(chars.join(""))
			: `${JSON.stringify(chars.slice(0, SHOWN_CHARS).join(""))}... (${[...text].length.toLocaleString("en-US")} characters; the exact text is in the details)`;
	const focus = scene.focus[0];
	const label = focus?.texts.find((said) => said.trim() !== "");
	const role = ROLE_WORDS[focus?.role ?? ""] ?? "field";
	const field =
		focus === undefined
			? "with no field known to have the keyboard"
			: label === undefined
				? `into a ${role} with no name`
				: `into the ${role} ${JSON.stringify([...visible(label)].slice(0, SHOWN_NAME).join(""))}`;
	const page = pageOf(scene);
	const app = [...visible(scene.front.app || scene.front.bundle)]
		.slice(0, SHOWN_NAME)
		.join("");
	const where = inAddressBar(scene)
		? "in the browser's address bar"
		: page !== undefined
			? `on ${visible(page.host)}`
			: `in ${app === "" ? "an app with no name" : app}`;
	const what =
		source === CONTACT_SOURCE
			? "a phone number or email stored for a contact"
			: source === UNCHECKED
				? "nothing known, but what this task read cannot all be checked now, so all typing asks"
				: `text this task read (${source})`;
	return `typing ${typed} ${field} ${where}; it matches ${what}`;
}

/**
 * Characters that end a field, or cannot be seen, or turn what follows around, written as
 * [U+XXXX] so that the owner sees them: C0 (tab, line feed and carriage return among them), DEL,
 * C1, the line and paragraph separators, the bidi controls and isolates, the zero-width and
 * invisible characters, and the byte order mark. Never raw, never as a space.
 */
function visible(text: string): string {
	return [...text]
		.map((char) => {
			const code = char.codePointAt(0) ?? 0;
			return unseen(code)
				? `[U+${code.toString(16).toUpperCase().padStart(4, "0")}]`
				: char;
		})
		.join("")
		.replace(/\s+/g, " ")
		.trim();
}

const unseen = (code: number): boolean =>
	code < 0x20 ||
	(code >= 0x7f && code <= 0x9f) ||
	code === 0xad ||
	code === 0x34f ||
	code === 0x61c ||
	code === 0x115f ||
	code === 0x1160 ||
	code === 0x180e ||
	(code >= 0x200b && code <= 0x200f) ||
	(code >= 0x2028 && code <= 0x202e) ||
	(code >= 0x2060 && code <= 0x206f) ||
	code === 0x3164 ||
	code === 0xfeff ||
	code === 0xffa0 ||
	(code >= 0xfff9 && code <= 0xfffb) ||
	(code >= 0xe0000 && code <= 0xe0fff);

/**
 * What was typed on a page since the last approved ask that showed it, as the owner is shown it:
 * the true count of every character typed (before any cap, folding or trimming), whether the
 * start was cut from memory, and the text kept, whole when short.
 */
function describeTyped(kept: Typed | undefined, now: string): string {
	const total = (kept?.total ?? 0) + [...now].length;
	const shown = [...visible(`${kept?.text ?? ""}${now}`)];
	const count = `${total.toLocaleString("en-US")} character${total === 1 ? "" : "s"} typed there`;
	if (kept?.cut === true)
		return `${count}; the start was cut from what is kept, which ends ${JSON.stringify(shown.slice(-SHOWN_CHARS).join(""))}`;
	if (shown.length <= SHOWN_CHARS && shown.length === total)
		return `${JSON.stringify(shown.join(""))} typed there`;
	return shown.length <= SHOWN_CHARS
		? `${count}: ${JSON.stringify(shown.join(""))}`
		: `${count}, starting ${JSON.stringify(shown.slice(0, SHOWN_CHARS).join(""))}`;
}

/**
 * Where an address goes, as the owner is shown it, and what a yes to opening it would do: a
 * host not on the list joins it for the rest of this task once the page opens.
 */
function aboutOpen(
	raw: string,
	hosts: readonly string[],
	opening: boolean,
): string {
	const host = `${opening ? "on" : "to"} ${openedHost(raw)}`;
	const said: string[] = [];
	if (onList(raw, hosts)) said.push(host);
	else if (exactHost(raw) === undefined)
		said.push(
			`${host}, which can never be on the list${opening ? "; a yes opens this one page only" : ""}`,
		);
	else
		said.push(
			`${host}, a host not on the list${opening ? `; a yes keeps ${openedHost(raw)} allowed for the rest of this task, once the page opens` : ""}`,
		);
	if (forwardsElsewhere(raw))
		said.push("its address holds another address it may forward to");
	return said.join("; ");
}

/** The host an address opens, as the owner is shown it. */
function openedHost(raw: string): string {
	try {
		return new URL(raw).host || visible(raw.slice(0, SHOWN_CHARS));
	} catch {
		return visible(raw.slice(0, SHOWN_CHARS));
	}
}

/**
 * The result as the model reads it: code's own fields, then every piece of outside text inside
 * a fence with a fresh random nonce, and one line saying the fence is data.
 */
export function renderResult(result: OwnerToolResult): string {
	const { status, code, data, untrusted } = scrub(result);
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
