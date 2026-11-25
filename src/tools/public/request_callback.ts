import { z } from "zod";
import { upsertTaskForCall } from "../../services/intake.js";
import { defineTool } from "../registry.js";
import { describe, reachableContact, shortText } from "./common.js";

const args = z.strictObject({
	reason: shortText(500).describe(
		"What the caller wants to be called back about.",
	),
	preferred_time_text: z
		.string()
		.max(200)
		.optional()
		.describe("When the caller prefers to be called, in their words."),
});

export const requestCallbackTool = defineTool({
	name: "request_callback",
	scope: "public",
	description: describe(
		"Ask the team to call the caller back. Use it when the caller wants a person later, when a fact is unknown, or when a transfer is unavailable. One per call; calling again updates it.",
	),
	args,
	tier: 1,
	async execute(ctx, input) {
		const body = [
			input.reason,
			input.preferred_time_text
				? `Preferred time: ${input.preferred_time_text}`
				: undefined,
		]
			.filter((line) => line !== undefined)
			.join("\n");
		const task = await upsertTaskForCall(ctx.deps, ctx.call.call_id, {
			kind: "callback",
			title: "Callback requested",
			body,
			// F1: never the registry's "request did not go through" task, nor another writer's.
			match: "kind_and_title",
		});
		// L-20: nothing promises a call back before there is a number to call.
		const phone =
			ctx.call.from_e164 ??
			(await reachableContact(ctx))?.callback_phone ??
			null;
		if (phone === null)
			return {
				status: "ok",
				code: "callback_needs_number",
				data: {
					guidance:
						"The team has the note but no number. The caller was just asked for one: take it with save_caller_details. Do not promise a call back yet.",
				},
				speak:
					"I've left a note for the team. What's the best number to reach you on?",
			};
		return {
			status: "ok",
			code: task.created ? "callback_requested" : "callback_updated",
			speak: "I've asked the team to call you back.",
		};
	},
});
