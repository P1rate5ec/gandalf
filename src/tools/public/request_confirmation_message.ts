import { z } from "zod";
import { queueMessage } from "../../services/outbox.js";
import { defineTool } from "../registry.js";
import {
	confirmedContact,
	describe,
	NEEDS_CONTACT,
	reachableContact,
} from "./common.js";

export const requestConfirmationMessageTool = defineTool({
	name: "request_confirmation_message",
	scope: "public",
	description: describe(
		"Request a written confirmation by text or email to the caller's confirmed contact details. It is queued for the team's approval; never say it has been sent.",
	),
	args: z.strictObject({ channel: z.enum(["sms", "email"]) }),
	tier: 1,
	async execute(ctx, input) {
		if (!ctx.deps.config.messaging.enabled)
			return { status: "unavailable", code: "messaging_not_enabled" };
		const contact = await confirmedContact(ctx);
		const to = input.channel === "sms" ? contact?.phone_e164 : contact?.email;
		if (contact === undefined || to === null || to === undefined) {
			if ((await reachableContact(ctx)) === undefined) return NEEDS_CONTACT;
			return {
				status: "unavailable",
				code: "no_message_address",
				data: {
					guidance:
						contact === undefined
							? "Do not ask for the number again: say no written message can go on this call, and offer a team note with request_callback."
							: "No confirmed address for that channel: offer the other channel, or take the missing one once with save_caller_details.",
				},
			};
		}
		const business = ctx.deps.config.business.name ?? "our team";
		await queueMessage(ctx.deps, {
			call_id: ctx.call.call_id,
			contact_id: contact.contact_id,
			channel: input.channel,
			to_address: to,
			template: "call_confirmation",
			body: `Thank you for calling ${business}. We have your request and will follow up.`,
		});
		return {
			status: "ok",
			code: "queued_for_approval",
			speak:
				"I'll have a confirmation sent to you once the team has approved it.",
		};
	},
});
