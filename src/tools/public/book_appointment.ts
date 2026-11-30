import { z } from "zod";
import {
	type Booked,
	bookAppointment,
	bookedOnCall,
	checkSlot,
} from "../../services/booking.js";
import { findLeadForCall } from "../../services/intake.js";
import { defineTool, type ToolContext, type ToolResult } from "../registry.js";
import {
	appointmentTypeArg,
	appointmentTypePayload,
	commitDraft,
	offerWords,
	resolveType,
} from "./appointment_type.js";
import {
	alternatives,
	alternativesSay,
	CONFIRM_RULE,
	describe,
	isoInstant,
	NEEDS_CONTACT,
	proposeAction,
	reachableContact,
	shortText,
	slotLabel,
} from "./common.js";
import { visitNumberLine } from "./visit.js";

const args = z.strictObject({
	starts_at: isoInstant.describe(
		"The starts_at of a slot returned by find_appointment_slots, unchanged.",
	),
	purpose: shortText(200).describe(
		"What the visit is for, for example 'deck estimate'.",
	),
	appointment_type: appointmentTypeArg,
});
const payload = z.strictObject({
	starts_at: isoInstant,
	purpose: z.string(),
	appointment_type: appointmentTypePayload,
});

async function slotProblem(
	code: string,
	ctx: Parameters<typeof alternatives>[0],
	type?: Parameters<typeof alternatives>[1],
): Promise<ToolResult> {
	if (code === "scheduling_disabled")
		return { status: "unavailable", code: "scheduling_not_configured" };
	const options = await alternatives(ctx, type);
	return {
		status: "unavailable",
		code: code === "slot_taken" ? "slot_taken" : "slot_not_bookable",
		data: { alternatives: options },
		speak: alternativesSay(options),
	};
}

/**
 * The data of a booking's result: the commit's and the repeat's (already_booked) share it, so
 * both always give the model the same keys (P6b-1 fix round 1; when C9's shorter commit result
 * is merged in, it changes here, for both).
 */
function bookedData(
	ctx: ToolContext,
	booked: Booked,
): { appointment_id: string; starts_at: string; label: string } {
	return {
		appointment_id: booked.appointment_id,
		starts_at: booked.starts_at.toISOString(),
		label: slotLabel(ctx, booked),
	};
}

/** P6b-1: the booking this call already made for the same caller, slot and type. */
function alreadyBooked(ctx: ToolContext, booked: Booked): ToolResult {
	const data = bookedData(ctx, booked);
	return {
		status: "ok",
		code: "already_booked",
		data,
		speak: `You're already booked for ${data.label}.${visitNumberLine(booked.visit_number)}`,
	};
}

export const bookAppointmentTool = defineTool({
	name: "book_appointment",
	scope: "public",
	description: describe(
		"Book an open slot for the caller. Requires the caller's confirmed contact details first (save_caller_details, then the caller agrees to its read-back).",
		CONFIRM_RULE,
	),
	args,
	tier: 2,
	payload,
	async execute(ctx, input) {
		const contact = await reachableContact(ctx);
		if (contact === undefined) return NEEDS_CONTACT;
		const resolved = resolveType(ctx.deps.config, input.appointment_type);
		if (!resolved.ok) return resolved.result;
		const { type } = resolved;
		const at = new Date(input.starts_at);
		// A repeat (a regenerated turn): the slot is taken by this caller's own booking.
		const existing = await bookedOnCall(ctx.deps, {
			call_id: ctx.call.call_id,
			contact_id: contact.contact_id,
			starts_at: at,
			...(type === undefined ? {} : { type }),
		});
		if (existing !== undefined) return alreadyBooked(ctx, existing);
		const slot = await checkSlot(ctx.deps, at, undefined, type);
		if (!slot.ok) return slotProblem(slot.error.code, ctx, type);
		// K-02: the model's free-text purpose is stored in the payload, never spoken.
		const readBack = `I can ${offerWords(resolved)} for ${slotLabel(ctx, slot.value)}.`;
		return proposeAction(
			ctx,
			"book_appointment",
			{
				starts_at: slot.value.starts_at.toISOString(),
				purpose: input.purpose,
				...(type === undefined ? {} : { appointment_type: type }),
			},
			readBack,
		);
	},
	async commit(ctx, confirmed) {
		const contact = await reachableContact(ctx);
		if (contact === undefined) return NEEDS_CONTACT;
		const type = confirmed.appointment_type;
		const draft = await commitDraft(ctx, contact, confirmed);
		if (draft !== undefined)
			return "result" in draft
				? draft.result
				: slotProblem(draft.problem, ctx, type);
		const lead = await findLeadForCall(
			ctx.deps,
			ctx.call.call_id,
			"construction",
		);
		const booked = await bookAppointment(ctx.deps, {
			call_id: ctx.call.call_id,
			contact_id: contact.contact_id,
			starts_at: new Date(confirmed.starts_at),
			purpose: confirmed.purpose,
			...(lead !== undefined ? { lead_id: lead.id } : {}),
			...(type !== undefined ? { type } : {}),
		});
		if (!booked.ok) {
			if (booked.error.code === "contact_not_confirmed") return NEEDS_CONTACT;
			return slotProblem(booked.error.code, ctx, type);
		}
		if (booked.value.already_booked === true)
			return alreadyBooked(ctx, booked.value);
		const data = bookedData(ctx, booked.value);
		return {
			status: "ok",
			data,
			speak: `You're booked for ${data.label}.${visitNumberLine(booked.value.visit_number)}`,
		};
	},
});
