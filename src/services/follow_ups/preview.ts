import { inArray } from "drizzle-orm";
import { followUpQueue } from "../../db/schema.js";
import {
	RUNNABLE_TRIGGERS,
	type RunnableTrigger,
} from "../../domain/automations/run/runnable.js";
import {
	maskEmailField,
	maskPhoneField,
} from "../../domain/safety/mask_contact_data.js";
import type { ServiceDeps } from "../deps.js";
import { addressFor, planDraft } from "./assemble.js";
import { BUILDERS } from "./builders.js";
import { loadContext, type SendChannel } from "./context.js";
import { draftKey } from "./drafts.js";
import { type BlockedTrigger, blockedBy } from "./run.js";

/*
 * The dry run: what the engine would do with every candidate now, and why not, switches
 * included. Reads only. Recipients are masked and no message text is in the report.
 */

export interface PreviewEntry {
	readonly trigger_id: RunnableTrigger;
	readonly contact_id: string;
	readonly recipient: string | null;
	readonly channel: SendChannel | null;
	readonly outcome:
		| "send"
		| "needs_approval"
		| "defer"
		| "skip"
		| "excluded"
		| "queued_already";
	readonly reason: string | null;
	readonly not_before: string | null;
	readonly detail: string | null;
}

export interface PreviewReport {
	readonly simulated: true;
	readonly switches_readable: boolean;
	readonly entries: readonly PreviewEntry[];
	readonly blocked: readonly BlockedTrigger[];
	readonly more: boolean;
}

export const DEFAULT_MAX_PREVIEW = 200;

function masked(channel: SendChannel, address: string): string | null {
	return channel === "sms" ? maskPhoneField(address) : maskEmailField(address);
}

export async function previewFollowUps(
	base: ServiceDeps,
	options: { readonly now: Date; readonly max_entries?: number },
): Promise<PreviewReport> {
	const deps: ServiceDeps = { ...base, clock: { now: () => options.now } };
	const ctx = await loadContext(deps, options.now);
	const max = options.max_entries ?? DEFAULT_MAX_PREVIEW;
	const entries: PreviewEntry[] = [];
	const blocked: BlockedTrigger[] = [];
	let more = false;
	for (const trigger of RUNNABLE_TRIGGERS) {
		const stuck = blockedBy(ctx, trigger);
		if (stuck !== undefined) {
			blocked.push(stuck);
			continue;
		}
		const drafts = await BUILDERS[trigger].drafts(ctx);
		const keys = drafts.map(draftKey);
		const queued = new Set(
			keys.length === 0
				? []
				: (
						await deps.db
							.select({ key: followUpQueue.idempotencyKey })
							.from(followUpQueue)
							.where(inArray(followUpQueue.idempotencyKey, keys))
					).map((row) => row.key),
		);
		for (const d of drafts) {
			if (entries.length >= max) {
				more = true;
				break;
			}
			const to = addressFor(ctx, d);
			const common = {
				trigger_id: trigger,
				contact_id: d.recipient.ref,
				recipient: to === undefined ? null : masked(to.channel, to.address),
				channel: to?.channel ?? null,
				not_before: null,
				detail: null,
			};
			if (queued.has(draftKey(d))) {
				entries.push({ ...common, outcome: "queued_already", reason: null });
				continue;
			}
			if (d.excluded !== null || to === undefined) {
				entries.push({
					...common,
					outcome: "excluded",
					reason: d.excluded ?? "no_address",
				});
				continue;
			}
			const planned = await planDraft(ctx, d, to);
			const skip = planned.effects.find((e) => e.kind === "skip");
			const failed = planned.effects.find((e) => e.kind === "failed");
			const { decision } = planned;
			if (decision === null || skip !== undefined || failed !== undefined) {
				entries.push({
					...common,
					outcome: "skip",
					reason: skip?.reason ?? failed?.fault ?? "invalid_input",
					detail:
						decision === null
							? null
							: (decision.audit.stop ??
								decision.audit.cap ??
								decision.audit.fact),
				});
				continue;
			}
			entries.push({
				...common,
				outcome: decision.outcome,
				reason: "reason" in decision ? decision.reason : null,
				not_before: decision.outcome === "defer" ? decision.not_before : null,
			});
		}
	}
	return {
		simulated: true,
		switches_readable: ctx.switches_readable,
		entries,
		blocked,
		more,
	};
}
