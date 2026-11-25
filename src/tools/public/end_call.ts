import { z } from "zod";
import { defineTool } from "../registry.js";
import { describe } from "./common.js";

const REASONS = [
	"conversation_complete",
	"caller_request",
	"abusive",
	"silence",
	"wrong_number",
	"spam",
	"other",
] as const;

/**
 * L-17: the closing words are code's: text in the same response as a tool call is never spoken
 * (K-03), so a model's own goodbye would be a dead line.
 */
const CLOSING: Readonly<Record<(typeof REASONS)[number], string>> = {
	conversation_complete: "Thanks for calling. Take care, goodbye.",
	caller_request: "Thanks for calling. Take care, goodbye.",
	abusive: "I'm going to end the call here. Goodbye.",
	silence: "I'll let you go for now. Goodbye.",
	wrong_number: "No problem at all. Goodbye.",
	spam: "Thanks, but we'll leave it there. Goodbye.",
	other: "Thanks for calling. Goodbye.",
};

export const endCallTool = defineTool({
	name: "end_call",
	scope: "public",
	description: describe(
		"End the call once the caller's needs are captured or they want to hang up. The system says the goodbye; do not write one. Use wrong_number or spam only when the caller clearly wants nothing from this business.",
	),
	args: z.strictObject({ reason: z.enum(REASONS) }),
	tier: 0,
	async execute(ctx, input) {
		const words = CLOSING[input.reason];
		return {
			status: "ok",
			speak:
				ctx.call.channel === "text"
					? words.replace("Thanks for calling.", "Thanks for getting in touch.")
					: words,
			effects: [{ type: "end_call", reason: input.reason }],
		};
	},
});
