import { z } from "zod";
import { businessOpenState } from "../../config/open_hours.js";
import { getCall } from "../../services/calls.js";
import type { ServiceDeps } from "../../services/deps.js";
import { requestTransfer, TRANSFERRING } from "../../services/transfers.js";
import {
	defineTool,
	type SessionEffect,
	type ToolContext,
	type ToolResult,
} from "../registry.js";
import { describe } from "./common.js";

const REASONS = [
	"caller_request",
	"urgent",
	"abusive",
	"confused",
	"dissatisfied",
	"other",
] as const;

/** P6b-1: a repeat while a transfer is under way: no second transfer effect, audit or task. */
const IN_PROGRESS: ToolResult = {
	status: "ok",
	code: "transfer_in_progress",
	speak: "I'm already connecting you with someone. Please stay on the line.",
};

async function decide(
	deps: ServiceDeps,
	call: ToolContext["call"],
	reason: (typeof REASONS)[number],
): Promise<ToolResult & { code: string }> {
	const target = deps.config.handoff.transfer_target_e164;
	const effects: SessionEffect[] = [{ type: "caller_asked_for_human" }];
	if (call.channel === "text") {
		return {
			status: "unavailable",
			code: "text_channel",
			effects,
			speak:
				"I can't connect you with anyone by text, but I can have someone call you back.",
		};
	}
	if (target === undefined) {
		return {
			status: "unavailable",
			code: "no_transfer_target",
			effects,
			speak:
				"I'm not able to transfer you right now, but I can have someone call you back.",
		};
	}
	// After hours code refuses the transfer, whatever the model asked; only a call marked
	// urgent (the lexicon or the emergency path) still goes through. Unknown hours: allowed.
	if (
		businessOpenState(deps.config, deps.clock.now()) === "closed" &&
		(await getCall(deps, call.call_id))?.urgent !== true
	) {
		return {
			status: "unavailable",
			code: "after_hours",
			effects,
			speak:
				"We're closed right now, so I can't connect you with anyone, but I can have someone call you back.",
		};
	}
	effects.push({ type: "transfer", target_e164: target, reason });
	return {
		status: "ok",
		code: TRANSFERRING,
		effects,
		speak: "I'll connect you with someone now.",
	};
}

export const transferToHumanTool = defineTool({
	name: "transfer_to_human",
	scope: "public",
	description: describe(
		"Transfer the caller to a person. Use it when the caller asks for a person, is upset, confused or abusive, or the situation is urgent. The destination is fixed by the business; you cannot choose it.",
		"Status unavailable means nobody can take a transfer now: offer a callback with request_callback.",
	),
	args: z.strictObject({ reason: z.enum(REASONS) }),
	tier: 1,
	async execute(ctx, input) {
		const requested = await requestTransfer(
			ctx.deps,
			{
				call_id: ctx.call.call_id,
				reason: input.reason,
				target_configured:
					ctx.deps.config.handoff.transfer_target_e164 !== undefined,
			},
			(txDeps) => decide(txDeps, ctx.call, input.reason),
			ctx.transfers?.withdrawn(),
		);
		if (requested.in_progress) return IN_PROGRESS;
		// P6b-1c: the session learns which request row its transfer is, so a cut can withdraw it.
		if (requested.result.code === TRANSFERRING)
			ctx.transfers?.decided(requested.request_id);
		return requested.result;
	},
});
