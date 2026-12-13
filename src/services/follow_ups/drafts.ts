import { createHash } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { contacts, contactTimezones } from "../../db/schema.js";
import { keyOf } from "../../domain/automations/engine/idempotency.js";
import type {
	OfferKind,
	RunnableTrigger,
} from "../../domain/automations/run/runnable.js";
import {
	LISTED_DEFAULTS,
	type SettingKey,
} from "../../domain/automations/run/settings.js";
import type { FollowUpContext } from "./context.js";

/*
 * A draft is one candidate message as a builder reads it from the database, before the
 * engine sees it. The same builder rebuilds it at claim time from its source record, so a
 * fact that changed since it was queued is read again. Nothing here decides to send.
 */

export interface Recipient {
	/** The engine's contact id: a contact, `owner`, or a record that names no contact. */
	readonly ref: string;
	readonly id: string | null;
	readonly phone: string | null;
	readonly email: string | null;
	readonly timezone: string | null;
	readonly erased_at: string | null;
}

export interface DraftRun {
	readonly id: string;
	/** Approved, not expired. */
	readonly approved: boolean;
	/** Channel to the template id the approved preview showed. */
	readonly templates: Readonly<Record<string, string>>;
}

export interface Draft {
	readonly trigger: RunnableTrigger;
	readonly source_id: string;
	readonly entity: string;
	readonly subject_id: string;
	readonly occurrence: string;
	readonly recipient: Recipient;
	readonly started_at: number;
	readonly due_at: number;
	readonly latest_at: number | null;
	readonly facts: Readonly<Record<string, string | undefined>>;
	/** A registry exclusion that holds now; the draft is then never queued or sent. */
	readonly excluded: string | null;
	readonly run: DraftRun | null;
	/** What stands behind a stated amount: an offer policy, or the issued invoice itself. */
	readonly offer: { kind: OfferKind | "invoice"; version_id: string } | null;
	/**
	 * D-165: the owner asked to approve each of these sends himself; the yes covers this version
	 * (the approved template's id), so a changed template needs a new yes.
	 */
	readonly approval: { version_id: string } | null;
}

export interface Builder {
	/** Settings without which the trigger sends nothing. */
	readonly needs: readonly SettingKey[];
	/** The drafts due around now; with a source id, that record's drafts only. */
	drafts(ctx: FollowUpContext, source_id?: string): Promise<Draft[]>;
}

export const MINUTE_MS = 60_000;
export const DAY_MS = 86_400_000;
/** The most records one builder reads in one run. */
export const MAX_SOURCES = 1000;

export function sha256Hex(text: string): string {
	return createHash("sha256").update(text, "utf8").digest("hex");
}

/** A safe id for one instance of a trigger: the same parts always give the same id. */
export function derivedId(prefix: string, ...parts: readonly string[]): string {
	return `${prefix}-${sha256Hex(JSON.stringify(parts)).slice(0, 40)}`;
}

export function draftKey(draft: Draft): string {
	return keyOf({
		trigger_id: draft.trigger,
		contact_id: draft.recipient.ref,
		subject_id: draft.subject_id,
		occurrence: draft.occurrence,
	});
}

export function missingSettings(
	ctx: FollowUpContext,
	builder: Builder,
): SettingKey[] {
	return builder.needs.filter((key) => ctx.settings[key] === undefined);
}

export function staleMs(ctx: FollowUpContext): number {
	return (
		(ctx.settings.stale_after_days ?? LISTED_DEFAULTS.stale_after_days) * DAY_MS
	);
}

/** The recipients of these contact ids, by id. An erased contact carries its erasure. */
export async function recipientsOf(
	ctx: FollowUpContext,
	ids: readonly (string | null)[],
): Promise<Map<string, Recipient>> {
	const wanted = [...new Set(ids.filter((id) => id !== null))];
	if (wanted.length === 0) return new Map();
	const rows = await ctx.deps.db
		.select({
			id: contacts.id,
			phone: contacts.phoneE164,
			email: contacts.email,
			deletedAt: contacts.deletedAt,
			timezone: contactTimezones.timezone,
		})
		.from(contacts)
		.leftJoin(contactTimezones, eq(contactTimezones.contactId, contacts.id))
		.where(inArray(contacts.id, wanted));
	return new Map(
		rows.map((row) => [
			row.id,
			{
				ref: row.id,
				id: row.id,
				phone: row.phone,
				email: row.email,
				timezone: row.timezone,
				erased_at: row.deletedAt?.toISOString() ?? null,
			},
		]),
	);
}

/** Someone who wrote or called and is on no contact record (no consent can cover them). */
export function strangerRecipient(
	kind: "call" | "inbound",
	recordId: string,
	address: string,
): Recipient {
	const email = address.includes("@");
	return {
		ref: `${kind}-${recordId}`,
		id: null,
		phone: email ? null : address,
		email: email ? address : null,
		timezone: null,
		erased_at: null,
	};
}

type DraftParts = Pick<
	Draft,
	| "trigger"
	| "source_id"
	| "entity"
	| "subject_id"
	| "occurrence"
	| "recipient"
	| "started_at"
	| "due_at"
> &
	Partial<Draft>;

export function draft(parts: DraftParts): Draft {
	return {
		latest_at: null,
		facts: {},
		excluded: null,
		run: null,
		offer: null,
		approval: null,
		...parts,
	};
}

/** The first reason that holds, in order. */
export function firstReason(
	...reasons: readonly (readonly [boolean, string])[]
): string | null {
	return reasons.find(([holds]) => holds)?.[1] ?? null;
}
