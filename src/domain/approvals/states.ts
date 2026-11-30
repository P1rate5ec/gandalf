import { err, ok, type Result } from "../shared/result.js";
import type { ApprovalKind, ApprovalState } from "./vocabularies.js";

/**
 * The approval state machine (owner tool server specification, sections 1 and 4).
 * `open`, then exactly one of approved, declined, expired or failed, each final. Only
 * the owner's console approves, fails or supersedes; an agent (anything over MCP) can
 * only decline; the system's sweep can only expire. An approval is expired when
 * now >= expires_at, as a read-back is (src/domain/confirmation/can_confirm.ts). Time is
 * read with the built-in Date.prototype.getTime applied to the value, so a subclass
 * cannot lie about it, and anything that is not a real, valid Date (a proxy, an object
 * built on Date.prototype) is expired, never an exception. The expiry must be exactly
 * the one the kind and the creation time dictate. Every lookup is an own-property
 * lookup, so a runtime string such as "constructor" fails closed.
 */

export const APPROVAL_ACTORS = Object.freeze([
	"agent",
	"owner_console",
	"system",
] as const);
export type ApprovalActor = (typeof APPROVAL_ACTORS)[number];

export type ApprovalAnswer = "approve" | "decline" | "supersede";
export type ApprovalResult = "approved" | "declined" | "superseded";

/** The only state changes, and who may make each. */
const TRANSITIONS: Readonly<
	Partial<
		Record<
			ApprovalState,
			Partial<Record<ApprovalState, readonly ApprovalActor[]>>
		>
	>
> = {
	open: {
		approved: ["owner_console"],
		declined: ["owner_console", "agent"],
		expired: ["owner_console", "system"],
		failed: ["owner_console"],
	},
};

const ANSWERS: Readonly<
	Record<
		ApprovalAnswer,
		{
			to: ApprovalState;
			result: ApprovalResult;
			actors: readonly ApprovalActor[];
		}
	>
> = {
	approve: { to: "approved", result: "approved", actors: ["owner_console"] },
	decline: {
		to: "declined",
		result: "declined",
		actors: ["owner_console", "agent"],
	},
	supersede: {
		to: "declined",
		result: "superseded",
		actors: ["owner_console"],
	},
};

const EXPIRY_HOURS: Readonly<Record<ApprovalKind, number>> = {
	owner_action: 72,
	tier4_send: 24,
};
const HOUR_MS = 3_600_000;
/** How far in the future a creation time may lie (clock skew) and still be approved. */
export const MAX_CLOCK_SKEW_MS = 300_000;

function own<V>(record: object, key: unknown): V | undefined {
	return typeof key === "string" && Object.hasOwn(record, key)
		? (record as Record<string, V>)[key]
		: undefined;
}

export function canTransitionApproval(
	from: ApprovalState,
	to: ApprovalState,
	actor: ApprovalActor,
): boolean {
	const exits = own<Partial<Record<ApprovalState, readonly ApprovalActor[]>>>(
		TRANSITIONS,
		from,
	);
	const actors = exits ? own<readonly ApprovalActor[]>(exits, to) : undefined;
	return actors?.includes(actor) ?? false;
}

const BUILT_IN_GET_TIME = Date.prototype.getTime;
/** The last time a Date can hold (ECMAScript: 8.64e15 ms either side of the epoch). */
const MAX_TIME = 8.64e15;

/**
 * The time of a real, valid Date read with the built-in getTime, whatever the value's
 * own methods say; undefined for anything else. Never throws.
 */
export function realDateTime(value: unknown): number | undefined {
	try {
		const time: unknown = Reflect.apply(BUILT_IN_GET_TIME, value, []);
		return typeof time === "number" && !Number.isNaN(time) ? time : undefined;
	} catch {
		return undefined;
	}
}

/** True at and after expiry, and for an expiry or clock that is not a real Date. */
export function isApprovalExpired(expiresAt: Date, now: Date): boolean {
	const expires = realDateTime(expiresAt);
	const at = realDateTime(now);
	if (expires === undefined || at === undefined) return true;
	return at >= expires;
}

/**
 * 72 hours for an owner action, 24 for a tier-4 send (section 11.3), as a plain Date.
 * Throws on an unknown kind, a creation time that is not a real Date, or an expiry past
 * the last representable date.
 */
export function approvalExpiresAt(kind: ApprovalKind, createdAt: Date): Date {
	const hours = own<number>(EXPIRY_HOURS, kind);
	if (hours === undefined) throw new RangeError("approval: unknown kind");
	const created = realDateTime(createdAt);
	if (created === undefined) {
		throw new RangeError("approval: invalid creation time");
	}
	const expires = created + hours * HOUR_MS;
	if (Math.abs(expires) > MAX_TIME) {
		throw new RangeError("approval: expiry past the last representable date");
	}
	return new Date(expires);
}

/**
 * The lifetime an approval of this kind has when `lifetime_ms` shortens it (an owner approval of
 * tier 2 lives 120 s, D-142): a positive whole number of milliseconds no longer than the kind's
 * own. Anything else (zero, negative, fractional, longer, not a number) is undefined: refused.
 */
function shortenedLifetime(
	kind: ApprovalKind,
	lifetime_ms: number,
): number | undefined {
	const hours = own<number>(EXPIRY_HOURS, kind);
	if (hours === undefined) return undefined;
	return Number.isSafeInteger(lifetime_ms) &&
		lifetime_ms > 0 &&
		lifetime_ms <= hours * HOUR_MS
		? lifetime_ms
		: undefined;
}

/**
 * True only when expires_at is exactly approvalExpiresAt(kind, created_at), or, with
 * `lifetime_ms`, exactly created_at plus that shorter lifetime. Never throws.
 */
export function isValidApprovalExpiry(
	kind: ApprovalKind,
	createdAt: Date,
	expiresAt: Date,
	lifetime_ms?: number,
): boolean {
	const expires = realDateTime(expiresAt);
	if (expires === undefined) return false;
	try {
		if (lifetime_ms === undefined)
			return realDateTime(approvalExpiresAt(kind, createdAt)) === expires;
		const lifetime = shortenedLifetime(kind, lifetime_ms);
		const created = realDateTime(createdAt);
		return (
			lifetime !== undefined &&
			created !== undefined &&
			created + lifetime === expires
		);
	} catch {
		return false;
	}
}

export interface ApprovalAnswerError {
	code: "already_answered" | "invalid_expiry" | "not_permitted" | "expired";
	message: string;
}

/**
 * Checks one answer to an approval. Only `approve` reads the expiry fields and the
 * clock: it is refused, in this order, when already answered (anything not `open`);
 * when its expiry is not the one the kind and creation time dictate, or it was created
 * more than MAX_CLOCK_SKEW_MS after now (it would never expire); when the actor may not
 * approve; when expired. `decline` and `supersede` are refused only when already
 * answered or not permitted: declining is always possible. Returns the new state and
 * result code.
 */
export function answerApproval(input: {
	state: ApprovalState;
	kind: ApprovalKind;
	created_at: Date;
	expires_at: Date;
	answer: ApprovalAnswer;
	actor: ApprovalActor;
	now: Date;
	/** A lifetime shorter than the kind's (isValidApprovalExpiry); never a longer one. */
	lifetime_ms?: number;
}): Result<{ to: ApprovalState; result: ApprovalResult }, ApprovalAnswerError> {
	if (input.state !== "open") {
		return err({
			code: "already_answered",
			message: "This approval has already been answered.",
		});
	}
	const answer = own<(typeof ANSWERS)[ApprovalAnswer]>(ANSWERS, input.answer);
	const approving = answer?.to === "approved";
	if (approving && !isIssuedSoundly(input)) {
		return err({
			code: "invalid_expiry",
			message:
				"This approval's expiry or creation time is not one its kind allows.",
		});
	}
	if (
		answer === undefined ||
		!answer.actors.includes(input.actor) ||
		!canTransitionApproval("open", answer.to, input.actor)
	) {
		return err({
			code: "not_permitted",
			message: "This actor may not give this answer.",
		});
	}
	if (approving && isApprovalExpired(input.expires_at, input.now)) {
		return err({ code: "expired", message: "This approval has expired." });
	}
	return ok({ to: answer.to, result: answer.result });
}

/**
 * The expiry is the one the kind dictates, and the creation time is not in the future
 * beyond the allowed clock skew. An invalid clock is left to the expiry check.
 */
function isIssuedSoundly(input: {
	kind: ApprovalKind;
	created_at: Date;
	expires_at: Date;
	now: Date;
	lifetime_ms?: number;
}): boolean {
	if (
		!isValidApprovalExpiry(
			input.kind,
			input.created_at,
			input.expires_at,
			input.lifetime_ms,
		)
	) {
		return false;
	}
	const created = realDateTime(input.created_at);
	const now = realDateTime(input.now);
	return (
		created !== undefined &&
		(now === undefined || created - now <= MAX_CLOCK_SKEW_MS)
	);
}
