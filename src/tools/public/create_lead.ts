import { z } from "zod";
import { LEAD_KINDS } from "../../domain/shared/enums.js";
import { getConfirmedContactForCall } from "../../services/contacts.js";
import { upsertLeadForCall } from "../../services/intake.js";
import { OUTCOME } from "../outcome_lines.js";
import { defineTool } from "../registry.js";
import { describe } from "./common.js";

const text = (max: number) => z.string().max(max).optional();

const args = z.strictObject({
	kind: z
		.enum(LEAD_KINDS)
		.describe(
			"construction for building or renovation work, product for items we sell, general otherwise.",
		),
	job_type: text(120).describe(
		"For construction: the kind of job, for example deck, roof repair, kitchen.",
	),
	location_text: text(300).describe("Where the job is, as the caller said it."),
	timing_text: text(300).describe(
		"When the caller wants the work done, in their words.",
	),
	budget_text: text(300).describe(
		"Only if the caller volunteered a budget. Never ask for one.",
	),
	details: text(2000).describe("Anything else the caller described."),
	wants_estimate: z
		.boolean()
		.optional()
		.describe("True when the caller asks for an estimate or a visit."),
});

export const createLeadTool = defineTool({
	name: "create_lead",
	scope: "public",
	description: describe(
		"Record what the caller needs as an inquiry so the team can follow up. Call it as soon as the need is clear, even before contact details are confirmed; call it again to add details (it updates the same inquiry).",
		"The result lists recommended fields still `missing` and whether contact details are still unconfirmed, so you know what to ask next.",
	),
	args,
	tier: 1,
	async execute(ctx, input) {
		const lead = await upsertLeadForCall(ctx.deps, ctx.call.call_id, {
			kind: input.kind,
			...(input.job_type !== undefined ? { job_type: input.job_type } : {}),
			...(input.location_text !== undefined
				? { location_text: input.location_text }
				: {}),
			...(input.timing_text !== undefined
				? { timing_text: input.timing_text }
				: {}),
			...(input.budget_text !== undefined
				? { budget_text: input.budget_text }
				: {}),
			...(input.details !== undefined ? { details: input.details } : {}),
			...(input.wants_estimate !== undefined
				? { wants_estimate: input.wants_estimate }
				: {}),
		});
		if (!lead.ok) {
			return {
				status: "needs_correction",
				code: lead.error.code,
				data: { issues: lead.error.issues },
			};
		}
		const contact = await getConfirmedContactForCall(
			ctx.deps,
			ctx.call.call_id,
		);
		return {
			status: "ok",
			data: {
				lead_id: lead.value.lead_id,
				updated: !lead.value.created,
				missing: lead.value.missing,
				contact_details_confirmed: contact !== undefined,
				estimate_requested: lead.value.estimate_task_id !== undefined,
			},
			// K-02: the caller hears it once, when the inquiry is first recorded.
			...(lead.value.created ? { speak: OUTCOME.passed_to_team } : {}),
		};
	},
});
