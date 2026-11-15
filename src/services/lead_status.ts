import { eq } from "drizzle-orm";
import { leads } from "../db/schema.js";
import {
	type Actor,
	allowedNextLeadStatuses,
	type MissingLeadField,
	missingToEnterLeadStatus,
	type TransitionError,
} from "../domain/lead/index.js";
import type { LeadStatus } from "../domain/shared/enums.js";
import { err, ok, type Result } from "../domain/shared/result.js";
import { recordAudit } from "./audit.js";
import {
	inTransaction,
	lockCall,
	type ServiceDeps,
	ServiceError,
	type Tx,
} from "./deps.js";
import { upsertTaskForCall } from "./tasks.js";

/**
 * Lead status changes (D-026). A lead moves only along permitted single edges of the
 * lead machine, and every edge's entry guard is evaluated against the stored lead; no
 * status is written that skips a guard.
 */

export type AdvanceError =
	| (TransitionError & { from: LeadStatus })
	| {
			/** An entry guard on the way refused (entering qualified without the details). */
			code: "lead_not_qualified";
			message: string;
			from: LeadStatus;
			missing: MissingLeadField[];
	  };

export type Advanced = { from: LeadStatus; to: LeadStatus; path: LeadStatus[] };

/**
 * Shortest permitted path of lead statuses from `from` to `to` for this actor, or null.
 * `canEnter` is each status's entry guard; a status it refuses is never stepped into.
 */
function pathTo(
	from: LeadStatus,
	to: LeadStatus,
	actor: Actor,
	canEnter: (status: LeadStatus) => boolean,
): LeadStatus[] | null {
	const queue: LeadStatus[][] = [[from]];
	const seen = new Set<LeadStatus>([from]);
	while (queue.length > 0) {
		const path = queue.shift() as LeadStatus[];
		const last = path[path.length - 1] as LeadStatus;
		if (last === to) return path;
		for (const next of allowedNextLeadStatuses(last, actor)) {
			if (seen.has(next) || !canEnter(next)) continue;
			seen.add(next);
			queue.push([...path, next]);
		}
	}
	return null;
}

const DETAIL_WORDS: Record<MissingLeadField, string> = {
	location: "location",
	timing: "timing",
};

function missingDetailsText(missing: readonly MissingLeadField[]): string {
	const words = missing.map((field) => DETAIL_WORDS[field]);
	return words.length === 1
		? `its ${words[0]} is`
		: `its ${words.join(" and ")} are`;
}

/**
 * Moves a lead toward `to` along permitted single edges, each with its entry guard
 * evaluated against the stored lead (D-026). When only a path through a refusing guard
 * exists, nothing is written: the lead stays at its current status, the refusal is
 * audited (`lead_transition_refused` with `data.missing`), the owner gets a task for the
 * call naming the missing details, and the error is returned. The call row is locked
 * before the lead, the same order as upsertLeadForCall.
 */
export async function advanceLeadInTx(
	tx: Tx,
	deps: ServiceDeps,
	lead_id: string,
	to: LeadStatus,
	actor: Actor,
): Promise<Result<Advanced, AdvanceError>> {
	const [owner] = await tx
		.select({ callId: leads.callId })
		.from(leads)
		.where(eq(leads.id, lead_id));
	if (owner === undefined)
		throw new ServiceError("advanceLead", "lead not found");
	if (owner.callId !== null) await lockCall(tx, owner.callId);
	const [lead] = await tx
		.select()
		.from(leads)
		.where(eq(leads.id, lead_id))
		.for("update");
	if (lead === undefined)
		throw new ServiceError("advanceLead", "lead not found");
	const from = lead.status;
	if (from === to) return ok({ from, to, path: [from] });
	const stored = {
		location_text: lead.locationText,
		timing_text: lead.timingText,
	};
	const missingFor = (status: LeadStatus) =>
		missingToEnterLeadStatus(lead.kind, status, stored);
	const path = pathTo(
		from,
		to,
		actor,
		(status) => missingFor(status).length === 0,
	);
	const now = deps.clock.now();
	if (path === null) {
		const unguarded = pathTo(from, to, actor, () => true);
		const missing = [
			...new Set(
				(unguarded ?? []).slice(1).flatMap((status) => missingFor(status)),
			),
		];
		await recordAudit(tx, {
			actor_type: actor,
			action: "lead_transition_refused",
			entity_type: "lead",
			entity_id: lead_id,
			call_id: lead.callId,
			data: unguarded === null ? { from, to } : { from, to, missing },
			at: now,
		});
		if (unguarded === null) {
			return err({
				code: "invalid_transition",
				message: `A lead cannot move from ${from} to ${to}.`,
				from,
			});
		}
		await upsertTaskForCall(deps, lead.callId, {
			kind: "follow_up",
			title: "Inquiry details missing",
			body: `The inquiry could not move to ${to}: ${missingDetailsText(missing)} not on file yet. Please get them from the caller.`,
			lead_id,
			match: "kind_and_title",
			actor,
		});
		return err({
			code: "lead_not_qualified",
			message: `A lead cannot move from ${from} to ${to} without its ${missing.join(" and ")}.`,
			from,
			missing,
		});
	}
	await tx
		.update(leads)
		.set({ status: to, updatedAt: now })
		.where(eq(leads.id, lead_id));
	await recordAudit(tx, {
		actor_type: actor,
		action: "lead_status_changed",
		entity_type: "lead",
		entity_id: lead_id,
		call_id: lead.callId,
		data: { from, to, path },
		at: now,
	});
	return ok({ from, to, path });
}

/** Moves a lead toward `to` (see advanceLeadInTx); a refusal is returned, not thrown. */
export function advanceLead(
	deps: ServiceDeps,
	lead_id: string,
	to: LeadStatus,
	actor: Actor,
): Promise<Result<Advanced, AdvanceError>> {
	return inTransaction(deps, (tx, txDeps) =>
		advanceLeadInTx(tx, txDeps, lead_id, to, actor),
	);
}
