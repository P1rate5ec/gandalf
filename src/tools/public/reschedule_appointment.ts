import { z } from "zod";
import type { Interval } from "../../domain/scheduling/index.js";
import {
	movedHereOnCall,
	rescheduleAppointment,
} from "../../services/appointment_changes.js";
import { checkSlot } from "../../services/booking.js";
import { VISIT_REQUEST_TITLE } from "../../services/unproven_visit.js";
import { defineTool, type ToolContext, type ToolResult } from "../registry.js";
import {
	CONFIRM_RULE,
	describe,
	isoInstant,
	proposeAction,
	slotLabel,
} from "./common.js";
import {
	OWNER_WILL_HANDLE,
	proofSchema,
	provenVisit,
	slotProblem,
	VISIT_GONE,
	visitNumberArg,
} from "./visit.js";

const args = z.strictObject({
	new_starts_at: isoInstant.describe(
		"The starts_at of a slot from find_appointment_slots, unchanged.",
	),
	visit_number: visitNumberArg,
});
const payload = z.strictObject({
	appointment_id: z.string(),
	new_starts_at: isoInstant,
	proof: proofSchema,
});

/**
 * The data of a move's result: the commit's and the repeat's (already_rescheduled) share it, so
 * both always give the model the same keys (P6b-1 fix round 1; when C9's shorter commit result
 * is merged in, it changes here, for both).
 */
function movedData(
	ctx: ToolContext,
	at: Interval,
): { starts_at: string; label: string } {
	return { starts_at: at.starts_at.toISOString(), label: slotLabel(ctx, at) };
}

/** P6b-1: the visit is already where this call moved it. */
function alreadyRescheduled(ctx: ToolContext, at: Interval): ToolResult {
	const data = movedData(ctx, at);
	return {
		status: "ok",
		code: "already_rescheduled",
		data,
		speak: `Your appointment is already moved to ${data.label}.`,
	};
}

export const rescheduleAppointmentTool = defineTool({
	name: "reschedule_appointment",
	scope: "public",
	description: describe(
		"Move the caller's upcoming visit to a new open slot: one booked on this call, or the one whose visit number they give. The number they are calling from is not proof.",
		CONFIRM_RULE,
	),
	args,
	tier: 3,
	payload,
	async execute(ctx, input) {
		const owned = await provenVisit(
			ctx,
			input.visit_number,
			VISIT_REQUEST_TITLE.reschedule_appointment,
		);
		if (!owned.ok) return owned.result;
		// A repeat of the move this call made (a regenerated turn): nothing to move.
		const moved = await movedHereOnCall(ctx.deps, {
			call_id: ctx.call.call_id,
			appointment_id: owned.visit.id,
			starts_at: new Date(input.new_starts_at),
		});
		if (moved !== undefined) return alreadyRescheduled(ctx, moved);
		const slot = await checkSlot(
			ctx.deps,
			new Date(input.new_starts_at),
			owned.visit.id,
		);
		if (!slot.ok) return slotProblem(ctx, slot.error.code);
		return proposeAction(
			ctx,
			"reschedule_appointment",
			{
				appointment_id: owned.visit.id,
				new_starts_at: slot.value.starts_at.toISOString(),
				proof: owned.proof,
			},
			`I'll move your appointment on ${slotLabel(ctx, owned.visit)} to ${slotLabel(ctx, slot.value)}.`,
		);
	},
	async commit(ctx, confirmed) {
		const moved = await rescheduleAppointment(ctx.deps, {
			call_id: ctx.call.call_id,
			appointment_id: confirmed.appointment_id,
			proof: confirmed.proof,
			new_starts_at: new Date(confirmed.new_starts_at),
		});
		if (!moved.ok)
			return moved.error.code === "not_your_appointment"
				? VISIT_GONE
				: slotProblem(ctx, moved.error.code);
		if (moved.value.status === "owner_will_handle") return OWNER_WILL_HANDLE;
		if (moved.value.status === "already_rescheduled")
			return alreadyRescheduled(ctx, moved.value);
		const data = movedData(ctx, moved.value);
		return {
			status: "ok",
			data,
			speak: `Done. Your appointment is now ${data.label}. Your visit number stays the same.`,
		};
	},
});
