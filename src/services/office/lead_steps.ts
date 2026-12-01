import { eq } from "drizzle-orm";
import { leads } from "../../db/schema.js";
import { allowedNextLeadStatuses } from "../../domain/lead/machines.js";
import { missingToEnterLeadStatus } from "../../domain/lead/qualify.js";
import type { LeadStatus } from "../../domain/shared/enums.js";
import { recordAudit } from "../audit.js";
import { inTransaction, isUuid, lockCall, type ServiceDeps } from "../deps.js";
import {
	type ActResult,
	already,
	isStale,
	NOT_FOUND,
	notAllowed,
	STALE,
} from "./act_common.js";

/*
 * One step of one lead, from the owner's page (F-03a, Task 5). Only a single step the lead
 * machine allows the owner, and never "quoted": a sent estimate makes a lead quoted (Q5). A
 * refusal names the missing detail, raises no task and writes no audit row (advanceLead, which
 * walks several steps for the receptionist, does both and is left as it is).
 */

export type StepTo = Exclude<LeadStatus, "quoted">;

const LABELS: Readonly<Record<StepTo, string>> = {
	new: "Reopen",
	contacted: "Contacted",
	qualified: "Qualified",
	estimate_scheduled: "Estimate visit booked",
	won: "Won",
	lost: "Lost",
};

export const CANNOT_MOVE = "This lead cannot be moved there now.";

const MISSING_WORDS: Readonly<Record<string, string>> = {
	location: "Add where the work is first.",
	timing: "Add when they want it first.",
	"location,timing": "Add where the work is and when they want it first.",
};

/** The buttons of a lead at this status: the machine's own single steps for the owner, less quoted. */
export function stepsFor(
	status: LeadStatus,
): readonly { readonly to: StepTo; readonly label: string }[] {
	return allowedNextLeadStatuses(status, "owner")
		.filter((to): to is StepTo => to !== "quoted")
		.map((to) => ({ to, label: LABELS[to] }));
}

/**
 * Moves the lead one step. In order: the lead exists; it is already there; the form is older
 * than the lead; the step is one the page offers; the details it needs are on file. The call's
 * row is locked before the lead's, as advanceLeadInTx does.
 */
export async function stepLead(
	deps: ServiceDeps,
	input: { lead_id: string; to: StepTo; seen_ms: number },
): Promise<ActResult<{ from: LeadStatus; to: LeadStatus }>> {
	if (!isUuid(input.lead_id)) return NOT_FOUND;
	return inTransaction(deps, async (tx) => {
		const [owner] = await tx
			.select({ callId: leads.callId })
			.from(leads)
			.where(eq(leads.id, input.lead_id));
		if (owner === undefined) return NOT_FOUND;
		if (owner.callId !== null) await lockCall(tx, owner.callId);
		const [lead] = await tx
			.select()
			.from(leads)
			.where(eq(leads.id, input.lead_id))
			.for("update");
		if (lead === undefined) return NOT_FOUND;
		const from = lead.status;
		const to = input.to as LeadStatus;
		if (from === to) return already(from);
		if (isStale(lead, input.seen_ms)) return STALE;
		if (!stepsFor(from).some((step) => step.to === to))
			return notAllowed(CANNOT_MOVE);
		const missing = missingToEnterLeadStatus(lead.kind, to, {
			location_text: lead.locationText,
			timing_text: lead.timingText,
		});
		if (missing.length > 0)
			return notAllowed(MISSING_WORDS[missing.join(",")] ?? CANNOT_MOVE);
		const now = deps.clock.now();
		await tx
			.update(leads)
			.set({ status: to, updatedAt: now })
			.where(eq(leads.id, lead.id));
		await recordAudit(tx, {
			actor_type: "owner",
			action: "lead_status_changed",
			entity_type: "lead",
			entity_id: lead.id,
			call_id: lead.callId,
			data: { from, to, path: [from, to] },
			at: now,
		});
		return { ok: true, value: { from, to } };
	});
}
