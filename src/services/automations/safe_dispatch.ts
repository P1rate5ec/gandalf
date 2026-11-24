import type {
	ClaimEffect,
	ClaimPorts,
	ClaimQueueRow,
	ClaimRunResult,
} from "../../domain/automations/engine/claim_contract.js";
import { applyClaimEffects } from "../../domain/automations/engine/claim_run.js";

/**
 * The only way a planned claim is carried out.
 *
 * An unattributed opt-out hold (CLM-24) must not close the row. The planner
 * returns a skip; this dispatcher reschedules instead, so the row stays open
 * and can be claimed again. A send is not transmitted unless the caller passes
 * allowTransmit. One caller passes true: src/services/follow_ups/run.ts, whose
 * sender is the local outbox it constructs itself (a row marked simulated). There
 * is no real sender in this repository, and a message does not leave the machine.
 */

const HOLD_MS = 60 * 60_000;

function rescheduled(
	tasks: readonly ClaimEffect[],
	notBefore: string,
): ClaimRunResult {
	return {
		status: "rescheduled",
		effects: [
			...tasks,
			{ kind: "reschedule", not_before: notBefore, reason: "not_due" },
		],
		error_code: null,
		provider_message_id: null,
	};
}

export async function carryOutSafely(
	row: ClaimQueueRow,
	effects: readonly ClaimEffect[],
	ports: ClaimPorts,
	options: { readonly allowTransmit: boolean; readonly nowIso: string },
): Promise<ClaimRunResult> {
	const tasks = effects.filter((effect) => effect.kind === "owner_task");
	const dispositions = effects.filter((effect) => effect.kind !== "owner_task");
	const only = dispositions.length === 1 ? dispositions[0] : undefined;
	const hold = only?.kind === "skip" && only.reason === "opt_out_uncertain";
	const blockedSend = only?.kind === "send" && options.allowTransmit !== true;
	if (hold || blockedSend) {
		for (const task of tasks) await ports.owner_tasks.raise(task);
		const notBefore = new Date(
			Date.parse(options.nowIso) + HOLD_MS,
		).toISOString();
		await ports.queue.reschedule(row.id, notBefore);
		return rescheduled(tasks, notBefore);
	}
	return applyClaimEffects(row, effects, ports);
}
