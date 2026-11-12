import { z } from "zod";
import { defineTool } from "../registry.js";
import { describe } from "./common.js";

const REASONS = [
	"conversation_complete",
	"caller_request",
	"abusive",
	"silence",
	"other",
] as const;

export const endCallTool = defineTool({
	name: "end_call",
	scope: "public",
	description: describe(
		"End the call after saying goodbye, once the caller's needs are captured or they want to hang up.",
	),
	args: z.strictObject({ reason: z.enum(REASONS) }),
	consequential: false,
	async execute(_ctx, input) {
		return {
			status: "ok",
			effects: [{ type: "end_call", reason: input.reason }],
		};
	},
});
