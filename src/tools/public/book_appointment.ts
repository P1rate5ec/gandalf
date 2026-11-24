import { z } from "zod";
import { bookAppointment, checkSlot } from "../../services/booking.js";
import { findLeadForCall } from "../../services/intake.js";
import { defineTool, type ToolResult } from "../registry.js";
import {
	alternatives,
	alternativesSay,
	CONFIRM_RULE,
	confirmedContact,
	describe,
	isoInstant,
	NEEDS_CONTACT,
	proposeAction,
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
});
const payload = z.strictObject({ starts_at: isoInstant, purpose: z.string() });

async function slotProblem(
	code: string,
	ctx: Parameters<typeof alternatives>[0],
): Promise<ToolResult> {
	if (code === "scheduling_disabled")
		return { status: "unavailable", code: "scheduling_not_configured" };
	const options = await alternatives(ctx);
	return {
		status: "unavailable",
		code: code === "slot_taken" ? "slot_taken" : "slot_not_bookable",
		data: { alternatives: options },
		speak: alternativesSay(options),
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
		if ((await confirmedContact(ctx)) === undefined) return NEEDS_CONTACT;
		const slot = await checkSlot(ctx.deps, new Date(input.starts_at));
		if (!slot.ok) return slotProblem(slot.error.code, ctx);
		// K-02: the model's free-text purpose is stored in the payload, never spoken.
		const readBack = `I can book an appointment for ${slotLabel(ctx, slot.value)}.`;
		return proposeAction(
			ctx,
			"book_appointment",
			{ starts_at: slot.value.starts_at.toISOString(), purpose: input.purpose },
			readBack,
		);
	},
	async commit(ctx, confirmed) {
		const contact = await confirmedContact(ctx);
		if (contact === undefined) return NEEDS_CONTACT;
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
		});
		if (!booked.ok) {
			if (booked.error.code === "contact_not_confirmed") return NEEDS_CONTACT;
			return slotProblem(booked.error.code, ctx);
		}
		const label = slotLabel(ctx, booked.value);
		return {
			status: "ok",
			data: {
				appointment_id: booked.value.appointment_id,
				starts_at: booked.value.starts_at.toISOString(),
				label,
			},
			speak: `You're booked for ${label}.${visitNumberLine(booked.value.visit_number)}`,
		};
	},
});
