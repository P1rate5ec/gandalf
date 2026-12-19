import { and, eq, inArray, isNotNull, notInArray } from "drizzle-orm";
import { estimates, leads } from "../../db/schema.js";
import type { LeadStatus } from "../../domain/shared/enums.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";
import {
	auditOwner,
	done,
	type OwnerResult,
	refuse,
} from "../follow_ups/owner_common.js";
import { advanceLeadInTx } from "../lead_status.js";
import { lockEstimate } from "./estimates.js";

/*
 * Lane settler (D-183, FL-273). An acceptance applied by the system leaves the lead where it was:
 * winning a lead is the owner's own edge of the lead machine. Instead of doing it for him, the
 * owner is offered one tap, "Mark lead won", on every accepted estimate whose lead is still open.
 *
 * The offer is read from what is on record (the estimate is accepted, it has a lead, the lead is
 * neither won nor lost); nothing is stored for it, so it cannot go stale and needs no clean-up.
 * The tap moves the lead as the owner through the lead machine, with its guards.
 */

const CLOSED: readonly LeadStatus[] = ["won", "lost"];

export interface LeadWonSuggestion {
	readonly estimate_id: string;
	readonly lead_id: string;
	readonly lead_status: LeadStatus;
}

const open = () =>
	and(
		eq(estimates.state, "accepted"),
		isNotNull(estimates.leadId),
		notInArray(leads.status, [...CLOSED]),
	);

/** The offers for these estimates (at most 500 ids), by estimate id. */
export async function leadWonSuggestions(
	deps: ServiceDeps,
	estimate_ids: readonly string[],
): Promise<Map<string, LeadWonSuggestion>> {
	const ids = [...new Set(estimate_ids.filter(isUuid))].slice(0, 500);
	const out = new Map<string, LeadWonSuggestion>();
	if (ids.length === 0) return out;
	const rows = await deps.db
		.select({ id: estimates.id, lead_id: leads.id, status: leads.status })
		.from(estimates)
		.innerJoin(leads, eq(leads.id, estimates.leadId))
		.where(and(inArray(estimates.id, ids), open()));
	for (const r of rows)
		out.set(r.id, {
			estimate_id: r.id,
			lead_id: r.lead_id,
			lead_status: r.status,
		});
	return out;
}

/** The offer for one estimate, or null when there is nothing to offer. */
export async function leadWonSuggestion(
	deps: ServiceDeps,
	estimate_id: string,
): Promise<LeadWonSuggestion | null> {
	return (
		(await leadWonSuggestions(deps, [estimate_id])).get(estimate_id) ?? null
	);
}

/**
 * OWNER ONLY. The owner's tap: the lead of this accepted estimate is won. A lead already won
 * answers the same and changes nothing; a lost lead, an estimate that is not accepted or one with
 * no lead is refused.
 */
export async function markLeadWon(
	deps: ServiceDeps,
	estimate_id: string,
): Promise<OwnerResult<{ lead_id: string; status: "won" }>> {
	return inTransaction(deps, async (tx, txDeps) => {
		const row = await lockEstimate(tx, estimate_id);
		if (row === undefined)
			return refuse("not_found", "There is no such estimate.");
		if (row.state !== "accepted")
			return refuse(
				"not_allowed",
				"Only an accepted estimate's lead can be marked won from here.",
			);
		if (row.leadId === null)
			return refuse("not_allowed", "This estimate has no lead.");
		const [lead] = await tx
			.select({ status: leads.status })
			.from(leads)
			.where(eq(leads.id, row.leadId));
		if (lead === undefined)
			return refuse("not_allowed", "This estimate has no lead.");
		if (lead.status === "won")
			return done({ lead_id: row.leadId, status: "won" });
		if (lead.status === "lost")
			return refuse(
				"not_allowed",
				"The lead was marked lost. Reopen it on the computer first.",
			);
		const won = await advanceLeadInTx(tx, txDeps, row.leadId, "won", "owner");
		if (!won.ok) return refuse("not_allowed", won.error.message);
		await auditOwner(
			tx,
			deps,
			"lead_won_after_acceptance",
			"lead",
			row.leadId,
			{
				estimate_id: row.id,
				from: won.value.from,
			},
		);
		return done({ lead_id: row.leadId, status: "won" });
	});
}
