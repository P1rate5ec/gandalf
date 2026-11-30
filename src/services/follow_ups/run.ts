import { inArray } from "drizzle-orm";
import { followUpQueue } from "../../db/schema.js";
import type { ClaimPorts } from "../../domain/automations/engine/claim_contract.js";
import { triggerRuns } from "../../domain/automations/engine/switches.js";
import {
	RUNNABLE_TRIGGERS,
	type RunnableTrigger,
} from "../../domain/automations/run/runnable.js";
import { STOP_CONFIRMATION } from "../../domain/automations/run/templates.js";
import { mayBeCardAddress } from "../../domain/delivery/card_address.js";
import { recordAudit } from "../audit.js";
import { carryOutSafely } from "../automations/safe_dispatch.js";
import type { ServiceDeps } from "../deps.js";
import {
	type Addressed,
	addressFor,
	claimFactsFor,
	plan,
	planDraft,
} from "./assemble.js";
import { BUILDERS } from "./builders.js";
import {
	type FollowUpContext,
	loadContext,
	type SendChannel,
} from "./context.js";
import {
	type Draft,
	draftKey,
	MINUTE_MS,
	missingSettings,
	sha256Hex,
} from "./drafts.js";
import { ownerTaskPort } from "./owner_tasks.js";
import {
	claimRowOf,
	enqueue,
	leaseNext,
	localOutboxSender,
	type QueueRow,
	queuePort,
	reconcileDelivered,
} from "./queue.js";
import { raiseSequenceTasks } from "./sequence_tasks.js";
import { planStopConfirmation } from "./stop_confirmation.js";

/*
 * One pass of the follow-up engine: read the owner's switches, build the candidates of the
 * triggers that are on, queue what the engine allows, then lease and carry out what is due.
 * Bounded, safe to run twice or twice at once, and safe to kill at any point. The only
 * sender is the local outbox constructed here, so nothing leaves this machine; that is why
 * allowTransmit may be true (it is never true for anything else).
 */

export interface RunOptions {
	readonly now: Date;
	readonly max_enqueue?: number;
	readonly max_claims?: number;
	/** Only these triggers are queued and carried out (one function tried on its own). */
	readonly only?: readonly RunnableTrigger[];
}

export interface RunTotals {
	queued: number;
	sent: number;
	rescheduled: number;
	skipped: number;
	awaiting_approval: number;
	failed: number;
	dead: number;
	reconciled: number;
	errors: number;
}

export interface RunReport {
	readonly simulated: true;
	readonly switches_readable: boolean;
	readonly triggers_on: readonly RunnableTrigger[];
	readonly blocked: readonly BlockedTrigger[];
	readonly totals: RunTotals;
	/** A bound was reached: run again. */
	readonly more: boolean;
}

export interface BlockedTrigger {
	readonly trigger_id: RunnableTrigger;
	readonly reason: "missing_fact";
	readonly facts: readonly string[];
}

export const DEFAULT_MAX_ENQUEUE = 200;
export const DEFAULT_MAX_CLAIMS = 200;
/** A row whose owner setting was unset after queueing waits; it is not closed. */
const UNSET_WAIT_MS = 60 * MINUTE_MS;

export function blockedBy(
	ctx: FollowUpContext,
	trigger: RunnableTrigger,
): BlockedTrigger | undefined {
	const missing = missingSettings(ctx, BUILDERS[trigger]);
	return missing.length === 0
		? undefined
		: {
				trigger_id: trigger,
				reason: "missing_fact",
				facts: missing.map((key) => `setting.${key}`),
			};
}

async function knownKeys(
	ctx: FollowUpContext,
	keys: readonly string[],
): Promise<Set<string>> {
	if (keys.length === 0) return new Set();
	const rows = await ctx.deps.db
		.select({ key: followUpQueue.idempotencyKey })
		.from(followUpQueue)
		.where(inArray(followUpQueue.idempotencyKey, [...keys]));
	return new Set(rows.map((row) => row.key));
}

/** Queues what the engine would send now, hold for quiet hours or ask about. */
async function enqueueDraft(ctx: FollowUpContext, d: Draft): Promise<boolean> {
	const to = addressFor(ctx, d);
	if (to === undefined) return false;
	// A campaign's one yes covers everyone in it, so it never covers an address that may be a card.
	if (d.run !== null && mayBeCardAddress(to.address)) return false;
	const { effects, decision } = await planDraft(ctx, d, to);
	if (decision === null) return false;
	const queued =
		decision.outcome === "send" ||
		decision.outcome === "needs_approval" ||
		(decision.outcome === "defer" && decision.reason === "quiet_hours");
	const held = effects.some((e) => e.kind === "skip");
	if (queued && !held) {
		const due =
			decision.outcome === "defer" ? new Date(decision.not_before) : ctx.now;
		return enqueue(ctx, d, to, decision, due);
	}
	/* A hold or a refused emergency alert tells the owner even though nothing is queued. */
	const port = ownerTaskPort(ctx.deps);
	for (const effect of effects)
		if (effect.kind === "owner_task") await port.raise(effect);
	return false;
}

async function enqueueAll(
	ctx: FollowUpContext,
	triggers: readonly RunnableTrigger[],
	max: number,
	totals: RunTotals,
): Promise<boolean> {
	for (const trigger of triggers) {
		const drafts = (await BUILDERS[trigger].drafts(ctx)).filter(
			(d) => d.excluded === null && d.due_at <= ctx.now_ms,
		);
		const known = await knownKeys(ctx, drafts.map(draftKey));
		for (const d of drafts) {
			if (known.has(draftKey(d))) continue;
			if (totals.queued >= max) return true;
			if (await enqueueDraft(ctx, d)) totals.queued++;
		}
	}
	return false;
}

/** The draft a queued row stands for, rebuilt from its source record now. */
export async function rebuild(
	ctx: FollowUpContext,
	row: QueueRow,
): Promise<{ draft: Draft; to: Addressed } | undefined> {
	const builder = BUILDERS[row.triggerId as RunnableTrigger];
	if (builder === undefined) return undefined;
	const drafts = await builder.drafts(ctx, row.sourceId);
	const d = drafts.find((one) => draftKey(one) === row.idempotencyKey);
	if (d === undefined || d.excluded !== null) return undefined;
	const to = addressFor(ctx, d, row.channel as SendChannel);
	return to === undefined ? undefined : { draft: d, to };
}

async function carryOut(
	ctx: FollowUpContext,
	row: QueueRow,
	lease_owner: string,
): Promise<keyof RunTotals> {
	if (await reconcileDelivered(ctx, row, lease_owner)) return "reconciled";
	const claim = claimRowOf(row);
	let planned: ReturnType<typeof plan>;
	if (row.triggerId === STOP_CONFIRMATION) {
		planned = await planStopConfirmation(ctx, row);
	} else {
		const trigger = row.triggerId as RunnableTrigger;
		const within = plan(ctx, claim, undefined);
		const died = within.effects.some((e) => e.kind === "dead");
		if (died) planned = within;
		else {
			const port = queuePort(ctx, row, lease_owner, null);
			if (blockedBy(ctx, trigger) !== undefined) {
				const wait = new Date(ctx.now_ms + UNSET_WAIT_MS).toISOString();
				await port.reschedule(row.id, wait);
				return "rescheduled";
			}
			const rebuilt = await rebuild(ctx, row);
			if (rebuilt === undefined) {
				/* The record moved on (cancelled, won, erased) or an exclusion now holds. */
				await port.markSkipped(row.id, "stopped");
				return "skipped";
			}
			const facts = await claimFactsFor(ctx, rebuilt.draft, rebuilt.to);
			planned = plan(ctx, claim, facts);
		}
	}
	const ports: ClaimPorts = {
		facts: {
			read: () => Promise.reject(new Error("facts are read before planning")),
		},
		queue: queuePort(ctx, row, lease_owner, planned.decision),
		sender: localOutboxSender(ctx, row),
		owner_tasks: ownerTaskPort(ctx.deps),
		clock: ctx.deps.clock,
		hasher: sha256Hex,
	};
	const result = await carryOutSafely(claim, planned.effects, ports, {
		allowTransmit: true,
		nowIso: ctx.now.toISOString(),
	});
	return result.status;
}

export async function runFollowUps(
	base: ServiceDeps,
	options: RunOptions,
): Promise<RunReport> {
	const deps: ServiceDeps = { ...base, clock: { now: () => options.now } };
	const ctx = await loadContext(deps, options.now);
	const totals: RunTotals = {
		queued: 0,
		sent: 0,
		rescheduled: 0,
		skipped: 0,
		awaiting_approval: 0,
		failed: 0,
		dead: 0,
		reconciled: 0,
		errors: 0,
	};
	const report = (
		on: readonly RunnableTrigger[],
		blocked: readonly BlockedTrigger[],
		more: boolean,
	): RunReport => ({
		simulated: true,
		switches_readable: ctx.switches_readable,
		triggers_on: on,
		blocked,
		totals,
		more,
	});
	/* Unreadable switches: every function is off and no queued row is judged by them. */
	if (!ctx.switches_readable) return report([], [], false);

	const { only } = options;
	const on = RUNNABLE_TRIGGERS.filter(
		(id) =>
			(only === undefined || only.includes(id)) &&
			triggerRuns(id, ctx.switches).runs,
	);
	const blocked = on
		.map((id) => blockedBy(ctx, id))
		.filter((b) => b !== undefined);
	const ready = on.filter((id) => !blocked.some((b) => b.trigger_id === id));
	let more = await enqueueAll(
		ctx,
		ready,
		options.max_enqueue ?? DEFAULT_MAX_ENQUEUE,
		totals,
	);
	const tasks = only === undefined ? await raiseSequenceTasks(ctx) : 0;

	const maxClaims = options.max_claims ?? DEFAULT_MAX_CLAIMS;
	const lease_owner = deps.ids.uuid();
	let claimed = 0;
	for (; claimed < maxClaims; claimed++) {
		const row = await leaseNext(ctx, lease_owner, only);
		if (row === undefined) break;
		try {
			totals[await carryOut(ctx, row, lease_owner)]++;
		} catch {
			/* Left leased: it is taken again when the lease runs out, up to the claim limit. */
			totals.errors++;
		}
	}
	more ||= claimed === maxClaims && maxClaims > 0;
	/* A pass that did nothing is not on record: a clock runs 1,440 a day, in a table that keeps all. */
	if (tasks > 0 || Object.values(totals).some((n) => n > 0))
		await recordAudit(deps.db, {
			actor_type: "system",
			action: "follow_up_run",
			data: { ...totals, tasks, triggers_on: on.length, simulated: true },
			at: ctx.now,
		});
	return report(on, blocked, more);
}
