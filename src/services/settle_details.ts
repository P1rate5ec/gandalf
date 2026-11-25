import { eq } from "drizzle-orm";
import { z } from "zod";
import { type contacts, pendingActions } from "../db/schema.js";
import { PREFERRED_CONTACT_METHODS } from "../domain/contact/index.js";
import { recordAudit } from "./audit.js";
import { callerIdOrNull } from "./caller_id.js";
import {
	type CallerDetailsInput,
	planPhone,
	resolveCallContact,
	saveUnverifiedCallerDetails,
} from "./contacts.js";
import { inTransaction, lockCall, type ServiceDeps } from "./deps.js";
import { upsertTaskForCall } from "./intake.js";
import type { PendingActionRow } from "./pending_actions.js";
import { lockPhone } from "./phone_plan.js";

// Task 13, fix rounds 1 and 2: the owner tasks' texts and the unverified store of caller details,
// split out of action_settle.ts (400-line rule). Every function here runs inside its caller's
// transaction, on that transaction's deps. Task bodies and audit data hold no caller data:
// tool names, codes, booleans and fixed text only.

export const DETAILS = "save_caller_details";
export type OwnerTask = {
	kind: "follow_up" | "review_unverified";
	title: string;
};
export const FOLLOW_UP: OwnerTask = {
	kind: "follow_up",
	title: "Caller did not finish confirming a request",
};
export const REVIEW: OwnerTask = {
	kind: "review_unverified",
	title: "Review unconfirmed caller details",
};
export const REJECTED: OwnerTask = {
	kind: "review_unverified",
	title: "Review caller details the caller rejected",
};
export const NOT_SAVED: OwnerTask = {
	kind: "follow_up",
	title: "Caller gave details that were not saved",
};
const ENDED =
	"The call ended before the caller confirmed the details read back.";
const SAVE_FAILED =
	"The caller confirmed these details on the call, but saving them did not go through.";
/** Ruling T: the values not stored keep what is on record. */
const SOME_NOT_STORED =
	"Some of them were not stored, so that details already on record are not overwritten; the call record has them. Confirm them with the caller.";

export const BODY = {
	/** Ruling P: every tool not finished, sorted by name. */
	follow_up: (tools: readonly string[]) =>
		tools.length === 1
			? `The caller did not confirm the ${tools[0]} request read back on this call, so it was not carried out. Read the call record and follow up with the caller.`
			: `The caller did not confirm these requests read back on this call, so they were not carried out: ${tools.join(", ")}. Read the call record and follow up with the caller.`,
	proposed: `${ENDED} They are stored flagged unverified; confirm them with the caller.`,
	failed: `${SAVE_FAILED} Details were stored unverified. Confirm them with the caller.`,
	proposed_partial: `${ENDED} ${SOME_NOT_STORED}`,
	failed_partial: `${SAVE_FAILED} ${SOME_NOT_STORED}`,
	/** Ruling K: closed during the call, nothing stored (also an unparsable payload). */
	unconfirmed:
		"The caller's details were read back but not confirmed during the call. They have not been stored; the call record has them.",
	rejected:
		"The caller rejected or corrected the details read back, and the call ended before new details were confirmed. Nothing was stored; call back to take them again.",
	not_saved:
		"The caller gave contact details on this call that were not read back or saved. Read the call record and confirm the details with the caller.",
} as const;

const detailsSchema = z.strictObject({
	full_name: z.string().optional(),
	phone_e164: z.string().optional(),
	phone_raw: z.string().optional(),
	email: z.string().optional(),
	address: z.string().optional(),
	preferred_contact_method: z.enum(PREFERRED_CONTACT_METHODS).optional(),
});

type Row = Pick<PendingActionRow, "toolName" | "status" | "result">;
type Contact = typeof contacts.$inferSelect;

export function resultOf(row: Row): Record<string, unknown> {
	return row.result !== null && typeof row.result === "object"
		? (row.result as Record<string, unknown>)
		: {};
}

/** Closed unconfirmed (caller, newer proposal or system), or failed details (addition B). */
export function settleable(row: Row): boolean {
	return (
		["expired", "declined", "superseded"].includes(row.status) ||
		(row.toolName === DETAILS && row.status === "failed")
	);
}

/** R3-W2-C1: reads only `status` and `result.closed_by`, never keys a settle merged in. */
export function rejectedByCaller(row: Row): boolean {
	return (
		row.status === "declined" ||
		(row.status === "superseded" && resultOf(row).closed_by === "caller")
	);
}

/** The payload's defined values, or undefined when it does not parse. */
function givenValues(payload: unknown): CallerDetailsInput | undefined {
	const parsed = detailsSchema.safeParse(payload);
	if (!parsed.success) return undefined;
	return Object.fromEntries(
		Object.entries(parsed.data).filter(([, v]) => v !== undefined),
	) as CallerDetailsInput;
}

/** Ruling T: a payload with no values (scrubbed by retention, or empty) gets no task. */
export function holdsNoValues(payload: unknown): boolean {
	const given = givenValues(payload);
	return given !== undefined && Object.keys(given).length === 0;
}

/** One owner task per call, kind and title (never a possible-duplicate review task). */
export async function raise(
	deps: ServiceDeps,
	call_id: string,
	task: OwnerTask,
	body: string,
	contact_id?: string,
): Promise<true> {
	const input = {
		...task,
		body,
		match: "kind_and_title",
		...(contact_id === undefined ? {} : { contact_id }),
	} as const;
	await upsertTaskForCall(deps, call_id, { ...input, actor: "system" });
	return true;
}

/** True when a provided value is not what the contact holds after the store. */
function someNotStored(c: Contact | undefined, d: CallerDetailsInput): boolean {
	if (c === undefined) return true;
	const differs = (given: string | undefined, ...held: (string | null)[]) =>
		given !== undefined && !held.includes(given);
	return (
		differs(d.full_name, c.fullName) ||
		differs(d.phone_e164, c.phoneE164, c.phoneRaw) ||
		differs(d.phone_raw, c.phoneRaw) ||
		differs(d.email, c.email) ||
		differs(d.preferred_contact_method, c.preferredContactMethod)
	);
}

/** A phone on record that an unverified store must not replace (ruling R, V.2). */
function keepsPhone(c: Contact | undefined): boolean {
	return (
		c !== undefined &&
		(c.phoneRaw !== null ||
			(c.phoneE164 !== null && c.phoneVerifiedAt !== null))
	);
}

/**
 * Stores `given` flagged unverified (R-06), never over a confirmed value. The held contact is
 * found as `writeCallerDetails` finds it (`resolveCallContact`: the call's own contact, else
 * the caller ID's owner). Ruling V: no phone value (raw or E.164) is stored when that contact
 * keeps a verified number or a raw number (V.2), or when the phone planner would move the
 * number from another contact (V.3; only a confirmed save may). Gives "partial" when anything
 * was not stored, undefined when nothing was.
 */
async function storeGiven(
	deps: ServiceDeps,
	call_id: string,
	given: CallerDetailsInput,
): Promise<"all" | "partial" | undefined> {
	return inTransaction(deps, async (tx, txDeps) => {
		const call = await lockCall(tx, call_id);
		// H1R-1: decided on the held contact under its row lock, taken in writeCallerDetails' order
		// (the call, the number, the call's own contact; phone_plan.ts).
		if (given.phone_e164 !== undefined) await lockPhone(tx, given.phone_e164);
		const held = await resolveCallContact(tx, call, true);
		const phoneGiven =
			given.phone_raw !== undefined || given.phone_e164 !== undefined;
		let dropPhone = phoneGiven && keepsPhone(held);
		// The same condition and planner as writeCallerDetails (unverified: no stamp).
		if (
			!dropPhone &&
			given.phone_e164 !== undefined &&
			(held?.phoneVerifiedAt ?? null) === null
		) {
			const callerId = callerIdOrNull(call.from_e164);
			const plan = await planPhone(tx, held, given.phone_e164, callerId, null);
			dropPhone = plan.moveFrom !== undefined;
		}
		const phone = ["phone_raw", "phone_e164"];
		const keep = Object.fromEntries(
			Object.entries(given).filter(([k]) => !(dropPhone && phone.includes(k))),
		) as CallerDetailsInput;
		const saved = await saveUnverifiedCallerDetails(txDeps, call_id, keep);
		if (dropPhone) return "partial";
		if (saved === undefined) return undefined;
		const after = await resolveCallContact(tx, await lockCall(tx, call_id));
		return someNotStored(after, keep) ? "partial" : "all";
	});
}

/**
 * Inside the caller's transaction: a settleable details action not rejected by the caller is
 * stored once; `{ stored_unverified: true }` is merged into `result` (other keys kept) with the
 * review task (addition D). A payload with no values is marked `{ no_values: true }`, with no
 * task and nothing stored (ruling T). Returns whether a task stands.
 */
export async function storeUnverified(
	deps: ServiceDeps,
	call_id: string,
	row: PendingActionRow,
): Promise<boolean> {
	const result = resultOf(row);
	if (result.stored_unverified === true) return true;
	if (result.no_values === true) return false;
	const mark = (key: "stored_unverified" | "no_values") =>
		deps.db
			.update(pendingActions)
			.set({ result: { ...result, [key]: true } })
			.where(eq(pendingActions.id, row.id));
	const given = givenValues(row.payload);
	let body: string = BODY.unconfirmed;
	if (given === undefined) {
		await recordAudit(deps.db, {
			actor_type: "system",
			action: "unverified_details_unparsable",
			entity_type: "pending_action",
			entity_id: row.id,
			call_id,
			data: { tool_name: DETAILS },
			at: deps.clock.now(),
		});
	} else if (Object.keys(given).length === 0) {
		await mark("no_values");
		return false;
	} else {
		const stored = await storeGiven(deps, call_id, given);
		const status = row.status === "failed" ? "failed" : "proposed";
		if (stored !== undefined)
			body =
				BODY[stored === "partial" ? (`${status}_partial` as const) : status];
	}
	await mark("stored_unverified");
	return raise(deps, call_id, REVIEW, body);
}
