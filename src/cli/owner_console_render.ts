import {
	type ParsedOwnerAction,
	parseOwnerActionPayload,
} from "../domain/approvals/payloads.js";
import { realDateTime } from "../domain/approvals/states.js";
import {
	APPROVAL_KINDS,
	CAMPAIGN_SWITCH_FUNCTIONS,
	OWNER_ACTIONS,
	PROTECTED_SWITCH_FUNCTIONS,
} from "../domain/approvals/vocabularies.js";
import { maskPhoneField } from "../domain/safety/mask_contact_data.js";
import { cleanUntrustedText } from "../domain/safety/untrusted_text.js";
import { err, ok, type Result } from "../domain/shared/result.js";

/**
 * How the approvals console shows one approval (owner tool server specification,
 * section 4, OW-29; security review findings F1, F7, F8). Every line but the contact
 * line is written by code from validated values. Each field of the view is checked as
 * it is (strings with typeof, dates read with the built-in Date.prototype methods), and
 * anything else shows as `unknown`; kind and action are checked independently; a
 * payload that does not validate shows as `INVALID (not shown)`. Caller-supplied text is
 * cleaned as the envelope cleans it, blank-drawing characters dropped, its whitespace
 * runs collapsed, at most two
 * combining marks kept per base character, at most 60 characters shown (with a
 * code-written count of the rest after the closing quote), its backslashes and
 * double-quote look-alikes escaped, labelled `caller said:` and put last. Times are UTC.
 *
 *   <first 8 of id>  <kind>  <action>  hash <first 12 of hash>  expires <YYYY-MM-DD HH:MM> UTC
 *     payload: <key=value, keys sorted>
 *     PROTECTED / CAMPAIGN / WARNING: ...      (at most one note)
 *     CANNOT BE APPROVED HERE: decline only    (when canApproveInConsole is false)
 *     contact: number <masked>, call on <YYYY-MM-DD>, caller said: "<value>"
 */

export const UNMASK_WARNING =
	"Approving sends this contact's full phone number and email to the model provider for 60 minutes; they stay in the agent's context and memory after the window ends.";

const CANNOT_APPROVE = "  CANNOT BE APPROVED HERE: decline only";
const PROTECTED_ON =
	"  PROTECTED: switching on lets it act on calls and leads again";
const CAMPAIGN_ON =
	"  CAMPAIGN: switching on sends marketing messages; each contact needs marketing consent";

export interface OwnerConsoleContact {
	/** Caller-supplied, stored as said: never trusted, never assumed a string. */
	readonly name: unknown;
	readonly phone: string | null;
	readonly source_call_at: Date | null;
}

/** As read from the database; every field is checked again before it is shown. */
export interface OwnerConsoleApprovalView {
	readonly id: string;
	readonly kind: string;
	readonly action: string;
	readonly payload: unknown;
	readonly payload_hash: string;
	readonly expires_at: Date;
	readonly contact: OwnerConsoleContact | null;
}

const UNKNOWN = "unknown";
const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHORT_ID_PATTERN = /^[0-9a-f]{8}$/i;
const HASH_PATTERN = /^[0-9a-f]{16}$/;
/** A backslash, and every character that can read as a closing double quote. */
const QUOTE_OR_BACKSLASH =
	/[\\"\u{2ba}\u{2dd}\u{5f4}\u{201c}-\u{201f}\u{2033}\u{2036}\u{3003}\u{301d}-\u{301f}\u{ff02}]/gu;
/**
 * Characters that draw as blank but are not whitespace and that the cleaner keeps (the
 * Braille pattern blank); dropped so a value cannot copy a code-written line's indent.
 */
const BLANK_DRAWING = /\u{2800}/gu;
const WHITESPACE_RUN = /\s+/gu;
const COMBINING_MARK = /^\p{M}$/u;
const MAX_MARKS_PER_BASE = 2;
const MAX_SHOWN_CHARS = 60;
const ELLIPSIS = String.fromCodePoint(0x2026);

const isOneOf = (values: readonly string[], value: unknown): value is string =>
	typeof value === "string" && values.includes(value);

/** A plain Date built from the value's real time, or undefined. */
function realDate(value: unknown): Date | undefined {
	const time = realDateTime(value);
	return time === undefined ? undefined : new Date(time);
}

const utcDay = (date: Date): string => date.toISOString().slice(0, 10);
const utcMinute = (date: Date): string =>
	`${utcDay(date)} ${date.toISOString().slice(11, 16)}`;

/** The first eight characters of a UUID string, lower case; null for anything else. */
export function approvalShortId(id: unknown): string | null {
	return typeof id === "string" && UUID_PATTERN.test(id)
		? id.slice(0, 8).toLowerCase()
		: null;
}

export interface ShortIdError {
	code: "ambiguous" | "not_found";
	message: string;
}

/** The one view whose id has this short id; never the first of several. */
export function findApprovalByShortId<V extends OwnerConsoleApprovalView>(
	views: readonly V[],
	short: string,
): Result<V, ShortIdError> {
	const wanted =
		typeof short === "string" && SHORT_ID_PATTERN.test(short)
			? short.toLowerCase()
			: undefined;
	const matches =
		wanted === undefined
			? []
			: views.filter((view) => approvalShortId(view.id) === wanted);
	const [only] = matches;
	if (matches.length > 1) {
		return err({
			code: "ambiguous",
			message: "More than one approval has that short id.",
		});
	}
	if (only === undefined) {
		return err({
			code: "not_found",
			message: "No approval has that short id.",
		});
	}
	return ok(only);
}

/** Code points with at most two combining marks after each base (or at the start). */
function limitMarks(text: string): string[] {
	const out: string[] = [];
	let marks = 0;
	for (const char of text) {
		if (!COMBINING_MARK.test(char)) {
			marks = 0;
			out.push(char);
		} else if (marks++ < MAX_MARKS_PER_BASE) {
			out.push(char);
		}
	}
	return out;
}

/** `caller said: "<value>"`, plus ` ...[+N chars]` when N characters were not shown. */
export function renderCallerValue(value: unknown): string {
	const chars = limitMarks(
		cleanUntrustedText(value)
			.replace(BLANK_DRAWING, "")
			.replace(WHITESPACE_RUN, " "),
	);
	const escaped = chars
		.slice(0, MAX_SHOWN_CHARS)
		.join("")
		.replace(QUOTE_OR_BACKSLASH, (char) => `\\${char}`);
	const hidden = chars.length - MAX_SHOWN_CHARS;
	const marker = hidden > 0 ? ` ${ELLIPSIS}[+${hidden} chars]` : "";
	return `caller said: "${escaped}"${marker}`;
}

/** The view's fields, each checked as it is; nothing here calls the view's own methods. */
interface CheckedView {
	readonly shortId: string | null;
	readonly kind: string | undefined;
	readonly action: string | undefined;
	readonly parsed: ParsedOwnerAction | undefined;
	readonly hash: string | undefined;
	readonly expires: Date | undefined;
}

function checkView(view: OwnerConsoleApprovalView): CheckedView {
	const action = isOneOf(OWNER_ACTIONS, view.action) ? view.action : undefined;
	const result =
		action === undefined
			? undefined
			: parseOwnerActionPayload(action, view.payload);
	return {
		shortId: approvalShortId(view.id),
		kind: isOneOf(APPROVAL_KINDS, view.kind) ? view.kind : undefined,
		action,
		parsed: result?.ok ? result.value : undefined,
		hash:
			typeof view.payload_hash === "string" &&
			HASH_PATTERN.test(view.payload_hash)
				? view.payload_hash
				: undefined,
		expires: realDate(view.expires_at),
	};
}

function approvable(checked: CheckedView): boolean {
	return (
		checked.kind === "owner_action" &&
		checked.parsed !== undefined &&
		checked.shortId !== null &&
		checked.hash !== undefined &&
		checked.expires !== undefined
	);
}

/**
 * True only for an owner action of a known action with a valid payload, a UUID id, a
 * valid hash and a real expiry date. Anything else the owner can only decline.
 */
export function canApproveInConsole(view: OwnerConsoleApprovalView): boolean {
	return approvable(checkView(view));
}

function headerLine(checked: CheckedView): string {
	const expires = checked.expires
		? `${utcMinute(checked.expires)} UTC`
		: UNKNOWN;
	return `${checked.shortId ?? UNKNOWN}  ${checked.kind ?? UNKNOWN}  ${checked.action ?? UNKNOWN}  hash ${checked.hash?.slice(0, 12) ?? UNKNOWN}  expires ${expires}`;
}

function payloadLine(parsed: ParsedOwnerAction | undefined): string {
	if (parsed === undefined) return "  payload: INVALID (not shown)";
	const fields = Object.entries(parsed.payload as Record<string, unknown>)
		.filter(([, value]) => value !== undefined)
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([key, value]) => `${key}=${String(value)}`);
	return `  payload: ${fields.join(" ")}`;
}

/** At most one note: a switch's PROTECTED or CAMPAIGN line, or the unmask warning. */
function noteLine(checked: CheckedView): string | undefined {
	if (checked.action === "request_unmask")
		return `  WARNING: ${UNMASK_WARNING}`;
	const parsed = checked.parsed;
	if (parsed?.action !== "set_automation_switch") return undefined;
	const key = parsed.payload.function_key;
	const protectedEntry = PROTECTED_SWITCH_FUNCTIONS.values.find(
		(entry) => entry.function_key === key,
	);
	if (protectedEntry) {
		return parsed.payload.on
			? PROTECTED_ON
			: `  PROTECTED: ${protectedEntry.reason}`;
	}
	return parsed.payload.on && CAMPAIGN_SWITCH_FUNCTIONS.includes(key)
		? CAMPAIGN_ON
		: undefined;
}

function contactLine(contact: OwnerConsoleContact): string {
	const number =
		typeof contact.phone === "string"
			? (maskPhoneField(contact.phone) ?? UNKNOWN)
			: UNKNOWN;
	const call = realDate(contact.source_call_at);
	const callOn = call ? utcDay(call) : UNKNOWN;
	return `  contact: number ${number}, call on ${callOn}, ${renderCallerValue(contact.name)}`;
}

/** The approval as at most five lines joined by "\n"; caller text can never add one. */
export function renderApprovalForOwner(view: OwnerConsoleApprovalView): string {
	const checked = checkView(view);
	const lines = [headerLine(checked), payloadLine(checked.parsed)];
	const note = noteLine(checked);
	if (note !== undefined) lines.push(note);
	if (!approvable(checked)) lines.push(CANNOT_APPROVE);
	const contact: unknown = view.contact;
	if (typeof contact === "object" && contact !== null) {
		lines.push(contactLine(contact as OwnerConsoleContact));
	}
	return lines.join("\n");
}
