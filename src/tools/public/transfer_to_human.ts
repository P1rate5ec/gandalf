import { z } from "zod";
import { recordAudit } from "../../services/audit.js";
import { defineTool, type SessionEffect } from "../registry.js";
import { describe } from "./common.js";

const REASONS = [
	"caller_request",
	"urgent",
	"abusive",
	"confused",
	"dissatisfied",
	"other",
] as const;

export const transferToHumanTool = defineTool({
	name: "transfer_to_human",
	scope: "public",
	description: describe(
		"Transfer the caller to a person. Use it when the caller asks for a person, is upset, confused or abusive, or the situation is urgent. The destination is fixed by the business; you cannot choose it.",
		"Status unavailable means nobody can take a transfer now: offer a callback with request_callback.",
	),
	args: z.strictObject({ reason: z.enum(REASONS) }),
	consequential: false,
	async execute(ctx, input) {
		const target = ctx.deps.config.handoff.transfer_target_e164;
		const effects: SessionEffect[] = [{ type: "caller_asked_for_human" }];
		await recordAudit(ctx.deps.db, {
			actor_type: "receptionist",
			action: "transfer_requested",
			call_id: ctx.call.call_id,
			data: { reason: input.reason, target_configured: target !== undefined },
			at: ctx.deps.clock.now(),
		});
		if (target === undefined) {
			return {
				status: "unavailable",
				code: "no_transfer_target",
				effects,
				say: "I'm not able to transfer you right now, but I can have someone call you back.",
			};
		}
		effects.push({
			type: "transfer",
			target_e164: target,
			reason: input.reason,
		});
		return {
			status: "ok",
			code: "transferring",
			effects,
			say: "I'll connect you with someone now.",
		};
	},
});
