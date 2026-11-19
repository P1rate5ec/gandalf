// HR-1 (the last check of the outage path, round 5): shared helpers for the files named
// w2_hr1_*. Test support only; every number is synthetic and none is part of a card.
//
// THE RULING (the coordinator's). Contact A holds the calling line's number N as a STATED
// `phone_e164` (confirmation V = A's `phone_verified_at`) and maybe a raw number R (confirmation
// RV = A's `phone_raw_verified_at`). A later call FROM line N saves N for contact B (ownership
// `caller_id`), confirmed or not: the line-owner move.
//   1. R null: A's raw becomes N with confirmation V.
//   2. R equals N: A keeps it; the marker is confirmed if either RV or V was.
//   3. R set, V null: A keeps R and RV unchanged.
//   4. R set, V set, RV null: N takes the raw slot with V; the unconfirmed R leaves the record.
//   5. R set, V set, RV set: the move does NOT happen. A is not changed at all (no release audit).
//      B does not take N as phone_e164; B keeps N as the non-owner duplicate branch does (raw),
//      never over a confirmed raw number of B. The call row keeps the line.
// In every case: no confirmed number A held is gone from A; no task or audit payload holds a
// digit run of N or R; B's own confirmed numbers stay; the duplicate task is raised as today.
// The seam is the two public entry points only (saveConfirmedCallerDetails and
// saveUnverifiedCallerDetails), on the embedded database or a real PostgreSQL server.
import { asc, eq } from "drizzle-orm";
import { expect } from "vitest";
import type { ManualClock } from "../../../src/adapters/clock/manual.js";
import type { Database } from "../../../src/db/client.js";
import { auditEvents, calls, contacts, tasks } from "../../../src/db/schema.js";
import { startCall } from "../../../src/services/calls.js";
import {
	saveConfirmedCallerDetails,
	saveUnverifiedCallerDetails,
} from "../../../src/services/contacts.js";
import type { ServiceDeps } from "../../../src/services/deps.js";

/** N: the calling line (a valid caller ID); R: A's second number; BR: B's own earlier number. */
export const LINE = "+14165550101";
export const RAW = "6475550166";
export const B_RAW = "9055550144";
/** Digit runs that must never appear in a task or an audit payload. */
export const FORBIDDEN_DIGITS = ["4165550101", "5550101", RAW, "5550166"];

export const DUPLICATE_TITLE = "Possible duplicate contact (phone)";
export const RELEASED = "contact_stated_phone_released";
const MINUTE = 60_000;

export type Save = "confirmed" | "unverified";
export const SAVES: readonly Save[] = ["confirmed", "unverified"];

export const save = (how: Save) =>
	how === "confirmed"
		? saveConfirmedCallerDetails
		: saveUnverifiedCallerDetails;

/** What A holds before the line owner's save. */
export interface ASpec {
	raw: "none" | "other" | "same";
	raw_confirmed: boolean;
	e164_confirmed: boolean;
}

export type Case = 1 | 2 | 3 | 4 | 5;

export function caseOf(spec: ASpec): Case {
	if (spec.raw === "none") return 1;
	if (spec.raw === "same") return 2;
	if (!spec.e164_confirmed) return 3;
	return spec.raw_confirmed ? 5 : 4;
}

/** A contact's phone columns, timestamps exact. */
export interface PhoneRow {
	e164: string | null;
	ownership: string | null;
	e164_at: string | null;
	raw: string | null;
	raw_at: string | null;
}

type ContactRow = typeof contacts.$inferSelect;

export const phoneOf = (c: ContactRow): PhoneRow => ({
	e164: c.phoneE164,
	ownership: c.phoneOwnership,
	e164_at: c.phoneVerifiedAt?.toISOString() ?? null,
	raw: c.phoneRaw,
	raw_at: c.phoneRawVerifiedAt?.toISOString() ?? null,
});

export async function contactRow(
	db: Database,
	id: string,
): Promise<ContactRow> {
	const [row] = await db.select().from(contacts).where(eq(contacts.id, id));
	if (row === undefined) throw new Error("no such contact");
	return row;
}

export async function contactOfCall(
	db: Database,
	call_id: string,
): Promise<ContactRow> {
	const [call] = await db
		.select({ contact: calls.contactId, from: calls.fromE164 })
		.from(calls)
		.where(eq(calls.id, call_id));
	if (call?.contact == null) throw new Error("no contact on the call");
	return contactRow(db, call.contact);
}

export async function callerIdOfCall(
	db: Database,
	call_id: string,
): Promise<string | null | undefined> {
	const [call] = await db
		.select({ from: calls.fromE164 })
		.from(calls)
		.where(eq(calls.id, call_id));
	return call?.from;
}

export async function callFrom(
	d: ServiceDeps,
	provider_call_id: string,
	from_e164: string | null,
): Promise<string> {
	const { call } = await startCall(d, {
		provider: "testvoice",
		provider_call_id,
		from_e164,
		to_e164: null,
		is_simulated: false,
	});
	return call.id;
}

const tick = (d: ServiceDeps) => (d.clock as ManualClock).advance(MINUTE);

/**
 * Contact A (its own call, no caller ID) holding N as a stated E.164 number and R per `spec`, the
 * raw number saved a minute before the E.164 one when they differ (so RV and V differ). Checks it.
 */
export async function setUpA(
	d: ServiceDeps,
	tag: string,
	spec: ASpec,
): Promise<ContactRow> {
	const call_id = await callFrom(d, `pc-hr1-a-${tag}`, null);
	const raw = spec.raw === "same" ? LINE : RAW;
	if (spec.raw === "none")
		await save(spec.e164_confirmed ? "confirmed" : "unverified")(d, call_id, {
			full_name: "Ana Lima",
			phone_e164: LINE,
		});
	else if (spec.raw === "same" && spec.raw_confirmed === spec.e164_confirmed)
		await save(spec.e164_confirmed ? "confirmed" : "unverified")(d, call_id, {
			full_name: "Ana Lima",
			phone_e164: LINE,
			phone_raw: raw,
		});
	else {
		await save(spec.raw_confirmed ? "confirmed" : "unverified")(d, call_id, {
			full_name: "Ana Lima",
			phone_raw: raw,
		});
		tick(d);
		await save(spec.e164_confirmed ? "confirmed" : "unverified")(d, call_id, {
			phone_e164: LINE,
		});
	}
	tick(d);
	const a = await contactOfCall(d.db as Database, call_id);
	const p = phoneOf(a);
	expect(
		{
			e164: p.e164,
			ownership: p.ownership,
			e164_confirmed: p.e164_at !== null,
			raw: p.raw,
			raw_confirmed: p.raw_at !== null,
		},
		"contact A (precondition)",
	).toEqual({
		e164: LINE,
		ownership: "stated",
		e164_confirmed: spec.e164_confirmed,
		raw: spec.raw === "none" ? null : raw,
		raw_confirmed: spec.raw === "none" ? false : spec.raw_confirmed,
	});
	return a;
}

/** The line owner's call from N; with `own_raw`, B first confirmed a number of its own. */
export async function lineOwnerCall(
	d: ServiceDeps,
	tag: string,
	own_raw: boolean,
): Promise<{ call_id: string; own_raw_at: string | null }> {
	const call_id = await callFrom(d, `pc-hr1-b-${tag}`, LINE);
	if (!own_raw) return { call_id, own_raw_at: null };
	await saveConfirmedCallerDetails(d, call_id, {
		full_name: "Bea Lima",
		phone_raw: B_RAW,
	});
	const at = d.clock.now().toISOString();
	tick(d);
	return { call_id, own_raw_at: at };
}

/** A after the line owner's save, per the ruling (case 2's marker compared as confirmed or not). */
export function expectedA(spec: ASpec, before: ContactRow): PhoneRow {
	const b = phoneOf(before);
	const released = { e164: null, ownership: null, e164_at: null };
	switch (caseOf(spec)) {
		case 1:
			return { ...released, raw: LINE, raw_at: b.e164_at };
		case 2:
			return { ...released, raw: LINE, raw_at: b.raw_at ?? b.e164_at };
		case 3:
			return { ...released, raw: b.raw, raw_at: b.raw_at };
		case 4:
			return { ...released, raw: LINE, raw_at: b.e164_at };
		case 5:
			return b;
	}
}

/** B after its save at `at`: N as its line number, or (case 5) as the raw number. */
export function expectedB(
	spec: ASpec,
	how: Save,
	at: string,
	own_raw_at: string | null,
): PhoneRow {
	const confirmedAt = how === "confirmed" ? at : null;
	const own = { raw: own_raw_at === null ? null : B_RAW, raw_at: own_raw_at };
	if (caseOf(spec) !== 5)
		return {
			e164: LINE,
			ownership: "caller_id",
			e164_at: confirmedAt,
			...own,
		};
	const none = { e164: null, ownership: null, e164_at: null };
	// A confirmed raw number of B is never overwritten.
	if (own_raw_at !== null) return { ...none, ...own };
	return { ...none, raw: LINE, raw_at: confirmedAt };
}

/** Compares, with case 2's marker reduced to "confirmed or not" (the stronger of the two). */
export function comparable(spec: ASpec, p: PhoneRow) {
	return caseOf(spec) === 2
		? { ...p, raw_at: p.raw_at === null ? "unconfirmed" : "confirmed" }
		: p;
}

/** Every confirmed number A held before is still on A afterwards. */
export function expectNoConfirmedNumberLost(
	before: ContactRow,
	after: ContactRow,
): void {
	const held = [
		before.phoneVerifiedAt !== null ? before.phoneE164 : null,
		before.phoneRawVerifiedAt !== null ? before.phoneRaw : null,
	].filter((n): n is string => n !== null);
	for (const n of held)
		expect(
			[after.phoneE164, after.phoneRaw],
			`A's confirmed number ${n === LINE ? "N" : "R"} is still on A`,
		).toContain(n);
}

/** Task titles and bodies and audit payloads holding a digit run of N or R (spacing ignored). */
export async function forbiddenDigitsInTasksAndAudit(
	db: Database,
): Promise<string[]> {
	const found: string[] = [];
	const check = (where: string, text: string) => {
		const digits = text.replace(/\D/g, "");
		for (const run of FORBIDDEN_DIGITS)
			if (digits.includes(run)) found.push(`${where}: ${text.slice(0, 200)}`);
	};
	for (const t of await db.select().from(tasks)) {
		check("task title", t.title);
		check("task body", t.body ?? "");
	}
	for (const a of await db.select().from(auditEvents))
		check(`audit ${a.action}`, JSON.stringify(a.data ?? {}));
	return found;
}

export async function auditRowsOf(db: Database, action: string) {
	return db
		.select()
		.from(auditEvents)
		.where(eq(auditEvents.action, action))
		.orderBy(asc(auditEvents.id));
}

export async function duplicateTasksOf(db: Database, call_id: string) {
	return (
		await db.select().from(tasks).where(eq(tasks.callId, call_id))
	).filter((t) => t.title === DUPLICATE_TITLE);
}

/** Every A shape of the ruling, with its label. */
export const SPECS: readonly [string, ASpec][] = [
	[
		"case 1, no raw number, N confirmed (pin)",
		{ raw: "none", raw_confirmed: false, e164_confirmed: true },
	],
	[
		"case 1, no raw number, N unconfirmed (pin)",
		{ raw: "none", raw_confirmed: false, e164_confirmed: false },
	],
	[
		"case 2, raw equals N, both confirmed (pin)",
		{ raw: "same", raw_confirmed: true, e164_confirmed: true },
	],
	[
		"case 2, raw equals N, only the raw confirmed (pin)",
		{ raw: "same", raw_confirmed: true, e164_confirmed: false },
	],
	[
		"case 2, raw equals N, only N's E.164 confirmed",
		{ raw: "same", raw_confirmed: false, e164_confirmed: true },
	],
	[
		"case 2, raw equals N, neither confirmed (pin)",
		{ raw: "same", raw_confirmed: false, e164_confirmed: false },
	],
	[
		"case 3, R unconfirmed, N unconfirmed (pin)",
		{ raw: "other", raw_confirmed: false, e164_confirmed: false },
	],
	[
		"case 3, R confirmed, N unconfirmed (pin)",
		{ raw: "other", raw_confirmed: true, e164_confirmed: false },
	],
	[
		"case 4, R unconfirmed, N confirmed",
		{ raw: "other", raw_confirmed: false, e164_confirmed: true },
	],
	[
		"case 5, R confirmed, N confirmed",
		{ raw: "other", raw_confirmed: true, e164_confirmed: true },
	],
];
