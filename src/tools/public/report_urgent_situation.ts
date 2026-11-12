import { z } from "zod";
import { markCallUrgent } from "../../services/calls.js";
import { PRIORITY_HIGH, upsertTaskForCall } from "../../services/intake.js";
import { defineTool } from "../registry.js";
import { describe, shortText } from "./common.js";

export const reportUrgentSituationTool = defineTool({
	name: "report_urgent_situation",
	scope: "public",
	description: describe(
		"Flag a possible emergency or danger (gas, fire, flooding, collapse, injury). Never assess the danger yourself: the server speaks the approved safety script and alerts the team.",
	),
	args: z.strictObject({
		summary: shortText(500).describe("What the caller reported, briefly."),
	}),
	consequential: false,
	async execute(ctx, input) {
		await upsertTaskForCall(ctx.deps, ctx.call.call_id, {
			kind: "urgent",
			title: "Urgent situation reported",
			body: input.summary,
			priority: PRIORITY_HIGH,
		});
		await markCallUrgent(ctx.deps, ctx.call.call_id);
		return {
			status: "ok",
			code: "urgent_flagged",
			effects: [
				{ type: "mark_urgent" },
				{ type: "speak_verbatim", text: ctx.deps.config.emergency.script_text },
			],
		};
	},
});
