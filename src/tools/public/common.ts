import { z } from "zod";
import { wrapReadBack } from "../../domain/confirmation/index.js";
import {
	formatAddressForSpeech,
	formatEmailForSpeech,
	normalizeAddress,
	normalizeEmail,
	normalizeName,
} from "../../domain/contact/index.js";
import { FactLedger, guardSpokenClaims } from "../../domain/safety/index.js";
import {
	type AppointmentType,
	formatSlotForSpeech,
	type Interval,
} from "../../domain/scheduling/index.js";
import { findSlots, schedulingRules } from "../../services/booking.js";
import { CallEndedError } from "../../services/call_ended.js";
import {
	type ConfirmedContact,
	getConfirmedContactForCall,
	getReachableContactForCall,
} from "../../services/contacts.js";
import { propose } from "../../services/pending_actions.js";
import type { ToolContext, ToolResult } from "../registry.js";

/** Appended to every public tool description. */
export const FACTS_RULE =
	"Prices, stock, availability, dates and business facts come only from tool results; never state one a tool did not return. When a result has `spoken_to_caller_by_system`, the caller has already heard those words: do not repeat them.";

/** Task 10: the model cannot confirm; the system records the caller's answer itself. */
export const CONFIRM_RULE =
	"The system reads details back to the caller and records the caller's answer itself; you cannot confirm anything. If the caller corrects something, call the tool again with the corrected details.";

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

/** For a booking or a request of this call's own record (contacts.ts); never for a message. */
export const reachableContact = (ctx: ToolContext) =>
	getReachableContactForCall(ctx.deps, ctx.call.call_id);

export const NEEDS_CONTACT: ToolResult = {
	status: "refused",
	code: "needs_contact_details",
	data: {
		guidance:
			"First collect and confirm the caller's name and phone number or email with save_caller_details. If they gave no number or email, or will not, say that the team needs a way to reach them, and file it with request_callback instead of asking again.",
	},
};

/** Proposes a pending action and returns the server-built read-back (R-05). */
export async function proposeAction(
	ctx: ToolContext,
	tool_name: string,
	payload: Record<string, unknown>,
	readBack: string,
): Promise<ToolResult> {
	// R2-W2-A1: the stored read-back is the unwrapped content; `speak` wraps it, so a
	// report cut inside the closing question still counts the content as heard.
	let action: { action_id: string };
	try {
		action = await propose(ctx.deps, {
			call_id: ctx.call.call_id,
			tool_name,
			payload,
			read_back: readBack,
		});
	} catch (error) {
		// EC-3: the call ended (the caller hung up while the model was answering): nothing to say.
		if (error instanceof CallEndedError)
			return { status: "refused", code: "call_ended" };
		throw error;
	}
	return {
		status: "needs_confirmation",
		data: { confirmation_id: action.action_id },
		speak: wrapReadBack(readBack),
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

/** F2: periods allowed after these words in a name (case-insensitive), besides a single-letter initial. */
export const NAME_ABBREVIATIONS: readonly string[] = [
	"mr",
	"mrs",
	"ms",
	"dr",
	"jr",
	"sr",
	"st",
	"prof",
	"rev",
	"mx",
	"mme",
];

/** F2: periods allowed after these words in an address (case-insensitive), besides a single letter. */
export const ADDRESS_ABBREVIATIONS: readonly string[] = [
	"st",
	"ave",
	"rd",
	"blvd",
	"dr",
	"ln",
	"ct",
	"pl",
	"cres",
	"sq",
	"terr",
	"pkwy",
	"hwy",
	"rte",
	"apt",
	"ste",
	"fl",
	"bldg",
	"no",
	"mt",
	"ft",
	"n",
	"s",
	"e",
	"w",
	"ne",
	"nw",
	"se",
	"sw",
	"po",
	"conc",
	"con",
	"twp",
	"int",
];

/**
 * F2 shape rules (with G3). Caps apply to the raw fragment after trimming and collapsing
 * whitespace; the character, comma and period rules apply to the raw and the spoken form.
 * Letters are any script with combining marks; a period is checked on its own.
 */
const SHAPES = {
	name: {
		max_words: 6,
		max_chars: 80,
		chars: /^[\p{L}\p{M} '’&,.-]*$/u,
		abbreviations: NAME_ABBREVIATIONS,
	},
	address: {
		max_words: 16,
		max_chars: 160,
		chars: /^[\p{L}\p{M}0-9 ,'’&#/.-]*$/u,
		abbreviations: ADDRESS_ABBREVIATIONS,
	},
} as const;

const CONTROL_CHARACTER = /\p{Cc}/u;
/** G3: in a name, a comma only directly before Jr or Sr ("Ana Lima, Jr."). */
const NAME_COMMA_NOT_BEFORE_SUFFIX = /,(?! ?(?:jr|sr)(?![\p{L}\p{M}]))/iu;
const SINGLE_LETTER = /^\p{L}\p{M}*$/u;

/** Every period directly follows a single letter or a listed abbreviation. */
function periodsAllowed(
	text: string,
	abbreviations: readonly string[],
): boolean {
	for (const match of text.matchAll(/([\p{L}\p{M}]*)\./gu)) {
		const word = match[1] ?? "";
		if (SINGLE_LETTER.test(word)) continue;
		if (!abbreviations.includes(word.toLowerCase())) return false;
	}
	return true;
}

/** F2: whether a name or address fragment lacks the shape of what it claims to be. */
function failsShape(
	field: ReadBackField,
	raw: string,
	spoken: string,
): boolean {
	if (field === "email") return false;
	const shape = SHAPES[field];
	if (CONTROL_CHARACTER.test(raw)) return true;
	// NFC: a precomposed and a combining spelling of the same name count the same.
	const collapsed = raw.normalize("NFC").trim().replace(/\s+/g, " ");
	if (
		collapsed.split(" ").length > shape.max_words ||
		[...collapsed].length > shape.max_chars
	)
		return true;
	return [collapsed, spoken.normalize("NFC")].some(
		(form) =>
			!shape.chars.test(form) ||
			!periodsAllowed(form, shape.abbreviations) ||
			(field === "name" && NAME_COMMA_NOT_BEFORE_SUFFIX.test(form)),
	);
}

/**
 * The guard's kinds that block a text (F1). A violation does not block only when it is
 * `money`, its raw text is only digits, the guard parsed no price from it (no
 * `amount_cents`), and those digits are the leading digit run of the trimmed text (a
 * street number, also in "100A", "100-102" or "905roofing@..."; G1). The guard reports
 * no position, so `raw` is compared with that run; at most one violation per text is
 * let through that way.
 */
function blockingKinds(text: string): string[] {
	// An empty ledger: a caller's own figures never count inside a name, email or address.
	const verdict = guardSpokenClaims(text, new FactLedger());
	if (verdict.ok) return [];
	const leadingDigits = /^\d+/.exec(text.trim())?.[0];
	let streetNumberSeen = false;
	const kinds: string[] = [];
	for (const v of verdict.violations) {
		const isStreetNumber =
			v.kind === "money" &&
			/^\d+$/.test(v.raw) &&
			v.amount_cents === undefined &&
			v.raw === leadingDigits;
		if (isStreetNumber && !streetNumberSeen) {
			streetNumberSeen = true;
			continue;
		}
		kinds.push(v.kind);
	}
	return kinds;
}

/**
 * Guards each model-supplied fragment, as it will be spoken, with an empty ledger
 * (K-02, R2-W2-C9). A name or address must first have the shape of one (F2, kind
 * `fragment_shape`); then the raw argument and its spoken form both pass the guard (F1).
 * A field is blocked if any check blocks. `violation_kinds` is the union of the blocking
 * kinds, each once.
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
		const spoken = spokenForm(field, fragment);
		const blocking = [
			...(failsShape(field, fragment, spoken) ? ["fragment_shape"] : []),
			...blockingKinds(fragment),
			...blockingKinds(spoken),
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
	type?: AppointmentType,
): Promise<{ starts_at: string; label: string }[]> {
	const found = await findSlots(ctx.deps, {
		limit: 3,
		...(type === undefined ? {} : { type }),
	});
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
