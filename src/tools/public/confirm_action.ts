import { z } from "zod";
import { defineTool } from "../registry.js";
import { describe } from "./common.js";

export const confirmActionTool = defineTool({
	name: "confirm_action",
	scope: "public",
	description: describe(
		"Confirm a pending read-back after the caller clearly agreed to it in their latest reply. Pass the confirmation_id returned by the tool that read the details back.",
		"The server refuses if the caller has not answered since the read-back, if keypad confirmation is required, or if it expired; then follow the guidance in the result.",
	),
	args: z.strictObject({ confirmation_id: z.string().min(1).max(64) }),
	consequential: false,
	async execute(ctx, input) {
		if (ctx.commitPending === undefined)
			return { status: "error", code: "internal" };
		return ctx.commitPending({
			action_id: input.confirmation_id,
			source: "model",
		});
	},
});
