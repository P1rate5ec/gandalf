import { z } from "zod";
import {
	decideReadBackMode,
	wrapReadBack,
} from "../../domain/confirmation/index.js";
import {
	formatAddressForSpeech,
	formatEmailForSpeech,
	normalizeAddress,
	normalizeEmail,
	normalizeName,
} from "../../domain/contact/index.js";
import { FactLedger, guardSpokenClaims } from "../../domain/safety/index.js";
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
	"Prices, stock, availability, dates and business facts come only from tool results; never state one a tool did not return. When a result has `spoken_to_caller_by_system`, the caller has already heard those words: do not repeat them.";

/** Interim wording until the model loses confirm_action (task 10). */
export const CONFIRM_RULE =
	"This does not save anything yet: the system reads the details back to the caller and returns a `confirmation_id`. Wait for the caller's answer, and only if they clearly agree call confirm_action with that id. If they correct something, call this tool again with the corrected values.";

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
	// R2-W2-A1: the stored read-back is the unwrapped content; `speak` wraps it, so a
	// report cut inside the closing question still counts the content as heard.
	const action = await propose(ctx.deps, {
		call_id: ctx.call.call_id,
		tool_name,
		payload,
		read_back: readBack,
		requires_dtmf: mode === "dtmf",
	});
	return {
		status: "needs_confirmation",
		data: {
			confirmation_id: action.action_id,
			confirmation_mode: mode === "dtmf" ? "keypad" : "voice",
		},
		speak: wrapReadBack(readBack, mode),
	};
}

export type ReadBackField = "name" | "email" | "address";

/** How a fragment of each field is said in a read-back (buildCallerDetailsReadBack). */
function spokenForm(field: ReadBackField, fragment: string): string {
	if (field === "email") {
		const email = normalizeEmail(fragment);
		return formatEmailForSpeech(email.ok ? email.value : fragment);
	}
	if (field === "address") {
		const address = normalizeAddress(fragment);
		return formatAddressForSpeech(address.ok ? address.value : fragment);
	}
	const name = normalizeName(fragment);
	return name.ok ? name.value : fragment;
}

/**
 * The kinds that block a fragment. A `money` violation whose raw text is only digits
 * (a street number, a unit) does not block: the guard reads any bare three-digit
 * number as money, which would refuse "500 Main Street" (coordinator ruling, task 4).
 */
function blockingKinds(text: string): string[] {
	// An empty ledger: a caller's own figures never count inside a name, email or address.
	const verdict = guardSpokenClaims(text, new FactLedger());
	if (verdict.ok) return [];
	return verdict.violations
		.filter((v) => !(v.kind === "money" && /^\d+$/.test(v.raw)))
		.map((v) => v.kind);
}

/**
 * Guards each model-supplied fragment, as it will be spoken, with an empty ledger
 * (K-02, R2-W2-C9): the raw argument and its spoken form are both checked, and a
 * field is blocked if either is. `violation_kinds` lists only blocking kinds, once.
 */
export function guardReadBackFragments(
	_ctx: ToolContext,
	fragments: Partial<Record<ReadBackField, string>>,
): { ok: true } | { ok: false; fields: string[]; violation_kinds: string[] } {
	const fields: string[] = [];
	const kinds = new Set<string>();
	for (const [field, fragment] of Object.entries(fragments) as [
		ReadBackField,
		string | undefined,
	][]) {
		if (fragment === undefined) continue;
		const blocking = [
			...blockingKinds(fragment),
			...blockingKinds(spokenForm(field, fragment)),
		];
		if (blocking.length === 0) continue;
		fields.push(field);
		for (const kind of blocking) kinds.add(kind);
	}
	return fields.length === 0
		? { ok: true }
		: { ok: false, fields, violation_kinds: [...kinds] };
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
