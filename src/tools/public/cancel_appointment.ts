import { z } from "zod";
import {
	cancelAppointment,
	cancelledOnCall,
} from "../../services/appointment_changes.js";
import { VISIT_REQUEST_TITLE } from "../../services/unproven_visit.js";
import { visitsOfCall } from "../../services/visit_number.js";
import { defineTool, type ToolContext, type ToolResult } from "../registry.js";
import { CONFIRM_RULE, describe, proposeAction, slotLabel } from "./common.js";
import {
	OWNER_WILL_HANDLE,
	proofSchema,
	provenVisit,
	VISIT_GONE,
	visitNumberArg,
} from "./visit.js";

const args = z.strictObject({ visit_number: visitNumberArg });
const payload = z.strictObject({
	appointment_id: z.string(),
	proof: proofSchema,
});

const ALREADY_CANCELLED: ToolResult = {
	status: "ok",
	code: "already_cancelled",
	speak: "That appointment is already cancelled.",
};

/**
 * P6b-1: a repeat of a cancel this call already made (a regenerated turn). Without a number it
 * counts only when the call has no upcoming visit of its own left; with one, only the visit this
 * call cancelled by that number. Checked before the number lookup, so a repeat is no wrong try.
 */
async function cancelledAlready(
	ctx: ToolContext,
	visit_number: string | undefined,
): Promise<boolean> {
	if (ctx.deps.config.scheduling.self_service_changes !== "visit_number")
		return false;
	if (visit_number === undefined) {
		if ((await visitsOfCall(ctx.deps, ctx.call.call_id)).length > 0)
			return false;
		return cancelledOnCall(ctx.deps, { call_id: ctx.call.call_id });
	}
	if (/^none$/i.test(visit_number)) return false;
	return cancelledOnCall(ctx.deps, {
		call_id: ctx.call.call_id,
		visit_number,
	});
}

export const cancelAppointmentTool = defineTool({
	name: "cancel_appointment",
	scope: "public",
	description: describe(
		"Cancel the caller's upcoming visit: one booked on this call, or the one whose visit number they give. First ask once whether they would rather move it, and why they are cancelling. Never offer a discount to keep it. The number they are calling from is not proof.",
		CONFIRM_RULE,
	),
	args,
	tier: 3,
	payload,
	async execute(ctx, input) {
		if (await cancelledAlready(ctx, input.visit_number))
			return ALREADY_CANCELLED;
		const owned = await provenVisit(
			ctx,
			input.visit_number,
			VISIT_REQUEST_TITLE.cancel_appointment,
		);
		if (!owned.ok) return owned.result;
		const proposed = await proposeAction(
			ctx,
			"cancel_appointment",
			{ appointment_id: owned.visit.id, proof: owned.proof },
			`I'll cancel your appointment on ${slotLabel(ctx, owned.visit)}.`,
		);
		return {
			...proposed,
			data: {
				...proposed.data,
				guidance:
					"If they would rather move it, use find_appointment_slots and reschedule_appointment instead.",
			},
		};
	},
	async commit(ctx, confirmed) {
		const cancelled = await cancelAppointment(ctx.deps, {
			call_id: ctx.call.call_id,
			appointment_id: confirmed.appointment_id,
			proof: confirmed.proof,
		});
		if (!cancelled.ok) return VISIT_GONE;
		if (cancelled.value.status === "owner_will_handle")
			return OWNER_WILL_HANDLE;
		if (cancelled.value.status === "already_cancelled")
			return ALREADY_CANCELLED;
		return { status: "ok", speak: "Done. Your appointment is cancelled." };
	},
});
