import { z } from "zod";
import {
	decideReadBackMode,
	wrapReadBack,
} from "../../domain/confirmation/index.js";
import {
	formatSlotForSpeech,
	type Interval,
} from "../../domain/scheduling/index.js";
import { findSlots, schedulingRules } from "../../services/booking.js";
import {
	type ConfirmedContact,
	getConfirmedContactForCall,
} from "../../services/contacts.js";
import { propose } from "../../services/pending_actions.js";
import type { ToolContext, ToolResult } from "../registry.js";

/** Appended to every public tool description. */
export const FACTS_RULE =
	"Prices, stock, availability, dates and business facts come only from tool results; never state one a tool did not return. When a result has a `say` field, speak it as given.";

export const CONFIRM_RULE =
	"This does not save anything yet: it returns a read-back in `say` and a `confirmation_id`. Speak the read-back, wait for the caller's answer, and only if they clearly agree call confirm_action with that id. If they correct something, call this tool again with the corrected values.";

export const shortText = (max: number) => z.string().trim().min(1).max(max);

/** Strict ISO 8601 instant with an explicit offset. */
export const isoInstant = z.iso.datetime({ offset: true });

export function describe(...parts: string[]): string {
	return [...parts, FACTS_RULE].join(" ");
}

export async function confirmedContact(
	ctx: ToolContext,
): Promise<ConfirmedContact | undefined> {
	return getConfirmedContactForCall(ctx.deps, ctx.call.call_id);
}

export const NEEDS_CONTACT: ToolResult = {
	status: "refused",
	code: "needs_contact_details",
	data: {
		guidance:
			"First collect and confirm the caller's name and phone number or email with save_caller_details.",
	},
};

/** Proposes a pending action and returns the server-built read-back (R-05). */
export async function proposeAction(
	ctx: ToolContext,
	tool_name: string,
	payload: Record<string, unknown>,
	readBack: string,
): Promise<ToolResult> {
	const mode = decideReadBackMode({
		last_caller_confidence: ctx.call.last_caller_confidence,
		low_confidence_threshold: ctx.deps.config.limits.low_confidence_threshold,
		last_input_kind:
			ctx.call.last_input_kind === "none" ? "event" : ctx.call.last_input_kind,
	});
	const say = wrapReadBack(readBack, mode);
	const action = await propose(ctx.deps, {
		call_id: ctx.call.call_id,
		tool_name,
		payload,
		read_back: say,
		requires_dtmf: mode === "dtmf",
	});
	return {
		status: "needs_confirmation",
		data: {
			confirmation_id: action.action_id,
			confirmation_mode: mode === "dtmf" ? "keypad" : "voice",
		},
		say,
	};
}

export function slotLabel(ctx: ToolContext, interval: Interval): string {
	const rules = schedulingRules(ctx.deps.config);
	const timezone = rules.ok
		? rules.value.timezone
		: (ctx.deps.config.locale.timezone ?? "UTC");
	return formatSlotForSpeech(interval, timezone, ctx.deps.clock.now());
}

/** A few fresh openings to offer after a refusal. */
export async function alternatives(
	ctx: ToolContext,
): Promise<{ starts_at: string; label: string }[]> {
	const found = await findSlots(ctx.deps, { limit: 3 });
	if (found.status !== "ok") return [];
	return found.slots.map((slot) => ({
		starts_at: slot.starts_at.toISOString(),
		label: slot.local_label,
	}));
}

export function alternativesSay(options: { label: string }[]): string {
	if (options.length === 0)
		return "That time is no longer available, and I don't see other openings right now.";
	return `That time is no longer available. I can offer ${options.map((o) => o.label).join(", or ")}.`;
}
