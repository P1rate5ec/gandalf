import { z } from "zod";
import { raiseUrgent } from "../../services/urgent.js";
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
	tier: 1,
	async execute(ctx, input) {
		await raiseUrgent(ctx.deps, ctx.call.call_id, { body: input.summary });
		return {
			status: "ok",
			code: "urgent_flagged",
			speak: ctx.deps.config.emergency.script_text,
			effects: [{ type: "mark_urgent" }],
		};
	},
});
