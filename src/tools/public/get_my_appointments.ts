import { z } from "zod";
import { VISIT_REQUEST_TITLE } from "../../services/unproven_visit.js";
import { defineTool } from "../registry.js";
import { describe, slotLabel } from "./common.js";
import { provenVisit, visitNumberArg } from "./visit.js";

export const getMyAppointmentsTool = defineTool({
	name: "get_my_appointments",
	scope: "public",
	description: describe(
		"Say when the caller's visit is: one booked on this call, or the one whose visit number they give. The number they are calling from is not proof of who they are.",
	),
	args: z.strictObject({ visit_number: visitNumberArg }),
	tier: 3,
	async execute(ctx, input) {
		const owned = await provenVisit(
			ctx,
			input.visit_number,
			VISIT_REQUEST_TITLE.get_my_appointments,
		);
		if (!owned.ok) return owned.result;
		const label = slotLabel(ctx, owned.visit);
		return {
			status: "ok",
			data: { starts_at: owned.visit.starts_at.toISOString(), label },
			speak: `Your visit is ${label}.`,
		};
	},
});
