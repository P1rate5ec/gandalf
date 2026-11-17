// OP-36 (regression pins): the raw phone's confirmation (`phone_raw_verified_at`, migration 0006)
// moves with its value through every writer, and erasure clears it with the number.
// - An E.164 number that planPhone keeps as raw (another contact holds it) goes through the same
//   guard and stamp as a raw number given directly: confirmed, it is stamped and never replaced
//   by an unverified save nor withdrawn; unverified, it never replaces a confirmed raw number and
//   stays withdrawable.
// - The line-owner move (the line's owner confirms a number another contact holds as stated)
//   carries the moved number's own confirmation onto that contact's raw field: confirmed stays
//   confirmed and protected, unconfirmed stays withdrawable; a raw number the contact already had
//   keeps its own value and confirmation. The old contact is left consistent.
// - Erasure clears the marker together with the number.
// In every test no contact row keeps a marker without a raw number.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { calls, contacts } from "../../../src/db/schema.js";
import { startCall } from "../../../src/services/calls.js";
import {
	saveConfirmedCallerDetails,
	saveUnverifiedCallerDetails,
} from "../../../src/services/contacts.js";
import { withdrawCallPhone } from "../../../src/services/phone_withdrawal.js";
import { deleteContactData } from "../../../src/services/retention.js";
import { createTestDeps, type TestDeps } from "./support.js";

/** The line (a valid caller ID) and two other numbers; none is part of a card. */
const LINE = "+14165550101";
const LINE_DIGITS = "4165550101";
const KEPT = "+14165550177";
const KEPT_DIGITS = "4165550177";
const OTHER_E164 = "+16475550199";
const RAW = "416 555 0188";
const SECOND_RAW = "6475550166";

let deps: TestDeps | undefined;
afterEach(async () => {
	await deps?.close();
	deps = undefined;
});

async function callFrom(
	d: TestDeps,
	provider_call_id: string,
	from_e164: string | null = null,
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

interface Phone {
	e164: string | null;
	ownership: string | null;
	e164_confirmed: boolean;
	raw: string | null;
	raw_confirmed: boolean;
}

async function phoneOfCall(d: TestDeps, call_id: string): Promise<Phone> {
	const [call] = await d.db
		.select({ contact: calls.contactId })
		.from(calls)
		.where(eq(calls.id, call_id));
	const [c] = await d.db
		.select()
		.from(contacts)
		.where(eq(contacts.id, call?.contact ?? ""));
	if (c === undefined) throw new Error("no contact on the call");
	return {
		e164: c.phoneE164,
		ownership: c.phoneOwnership,
		e164_confirmed: c.phoneVerifiedAt !== null,
		raw: c.phoneRaw,
		raw_confirmed: c.phoneRawVerifiedAt !== null,
	};
}

/** No contact row keeps a raw-number confirmation without a raw number. */
async function expectNoOrphanMarker(d: TestDeps): Promise<void> {
	const orphans = (await d.db.select().from(contacts)).filter(
		(c) => c.phoneRawVerifiedAt !== null && c.phoneRaw === null,
	);
	expect(
		orphans.map((c) => c.id),
		"a marker without a raw number",
	).toEqual([]);
}

/** Another contact (its own call) that holds `phone` as a stated E.164 number. */
async function holderOf(d: TestDeps, n: string, phone: string) {
	const call_id = await callFrom(d, `pc-r6-holder-${n}`);
	await saveUnverifiedCallerDetails(d, call_id, {
		full_name: "Holder Testcaller",
		phone_e164: phone,
	});
	expect(
		(await phoneOfCall(d, call_id)).e164,
		"the holder (precondition)",
	).toBe(phone);
	return call_id;
}

describe("OP-36: an E.164 number kept as raw goes through the raw guard and stamp", () => {
	test("OP-36 regression pin: confirmed and kept as raw: stamped, then never replaced by an unverified save (raw or kept as raw) nor withdrawn", async () => {
		const d = await createTestDeps();
		deps = d;
		await holderOf(d, "1", KEPT);
		await holderOf(d, "2", OTHER_E164);
		const mine = await callFrom(d, "pc-r6-kept-1");
		await saveConfirmedCallerDetails(d, mine, {
			full_name: "Ana Lima",
			phone_e164: KEPT,
		});
		const kept: Phone = {
			e164: null,
			ownership: null,
			e164_confirmed: false,
			raw: KEPT,
			raw_confirmed: true,
		};
		expect(await phoneOfCall(d, mine), "kept as raw, stamped").toEqual(kept);
		await saveUnverifiedCallerDetails(d, mine, { phone_raw: SECOND_RAW });
		await saveUnverifiedCallerDetails(d, mine, { phone_e164: OTHER_E164 });
		expect(await withdrawCallPhone(d, mine, [KEPT_DIGITS])).toBe(false);
		expect(await phoneOfCall(d, mine)).toEqual(kept);
		await expectNoOrphanMarker(d);
	});

	test("OP-36 regression pin: a confirmed raw number, then an unverified E.164 number kept as raw: the confirmed one stays", async () => {
		const d = await createTestDeps();
		deps = d;
		await holderOf(d, "3", KEPT);
		const mine = await callFrom(d, "pc-r6-kept-2");
		await saveConfirmedCallerDetails(d, mine, {
			full_name: "Ana Lima",
			phone_raw: RAW,
		});
		const confirmed = await phoneOfCall(d, mine);
		expect(confirmed.raw_confirmed, "confirmed (precondition)").toBe(true);
		await saveUnverifiedCallerDetails(d, mine, { phone_e164: KEPT });
		expect(await phoneOfCall(d, mine)).toEqual(confirmed);
		await expectNoOrphanMarker(d);
	});

	test("OP-36 regression pin: unverified and kept as raw: not stamped, and withdrawn with its marker when its digits prove to be a card's", async () => {
		const d = await createTestDeps();
		deps = d;
		await holderOf(d, "4", KEPT);
		const mine = await callFrom(d, "pc-r6-kept-3");
		await saveUnverifiedCallerDetails(d, mine, {
			full_name: "Ana Lima",
			phone_e164: KEPT,
		});
		expect((await phoneOfCall(d, mine)).raw_confirmed).toBe(false);
		expect(await withdrawCallPhone(d, mine, [KEPT_DIGITS])).toBe(true);
		expect(await phoneOfCall(d, mine)).toEqual({
			e164: null,
			ownership: null,
			e164_confirmed: false,
			raw: null,
			raw_confirmed: false,
		});
		await expectNoOrphanMarker(d);
	});
});

describe("OP-36: the line-owner move carries the moved number's own confirmation", () => {
	/** The line's owner calls from it and confirms it: the stated holder's number is moved. */
	async function lineOwnerConfirms(d: TestDeps, n: string): Promise<string> {
		const owner = await callFrom(d, `pc-r6-owner-${n}`, LINE);
		await saveConfirmedCallerDetails(d, owner, { phone_e164: LINE });
		expect(await phoneOfCall(d, owner), "the line owner").toEqual({
			e164: LINE,
			ownership: "caller_id",
			e164_confirmed: true,
			raw: null,
			raw_confirmed: false,
		});
		return owner;
	}

	test("OP-36 regression pin: a CONFIRMED stated number moved to the old contact's raw field stays confirmed and protected", async () => {
		const d = await createTestDeps();
		deps = d;
		const old = await callFrom(d, "pc-r6-move-1");
		await saveConfirmedCallerDetails(d, old, {
			full_name: "Ana Lima",
			phone_e164: LINE,
		});
		await lineOwnerConfirms(d, "1");
		const moved: Phone = {
			e164: null,
			ownership: null,
			e164_confirmed: false,
			raw: LINE,
			raw_confirmed: true,
		};
		expect(await phoneOfCall(d, old), "moved, still confirmed").toEqual(moved);
		await saveUnverifiedCallerDetails(d, old, { phone_raw: SECOND_RAW });
		expect(await withdrawCallPhone(d, old, [LINE_DIGITS])).toBe(false);
		expect(await phoneOfCall(d, old), "protected").toEqual(moved);
		await expectNoOrphanMarker(d);
	});

	test("OP-36 regression pin: an UNCONFIRMED stated number moved to the old contact's raw field stays withdrawable", async () => {
		const d = await createTestDeps();
		deps = d;
		const old = await callFrom(d, "pc-r6-move-2");
		await saveUnverifiedCallerDetails(d, old, {
			full_name: "Ana Lima",
			phone_e164: LINE,
		});
		await lineOwnerConfirms(d, "2");
		expect(await phoneOfCall(d, old), "moved, unconfirmed").toEqual({
			e164: null,
			ownership: null,
			e164_confirmed: false,
			raw: LINE,
			raw_confirmed: false,
		});
		expect(await withdrawCallPhone(d, old, [LINE_DIGITS])).toBe(true);
		expect((await phoneOfCall(d, old)).raw).toBeNull();
		await expectNoOrphanMarker(d);
	});

	test("OP-36 regression pin: the old contact's own CONFIRMED raw number (its stated E.164 unconfirmed) keeps its value and confirmation through the move", async () => {
		const d = await createTestDeps();
		deps = d;
		const old = await callFrom(d, "pc-r6-move-3");
		await saveConfirmedCallerDetails(d, old, {
			full_name: "Ana Lima",
			phone_raw: RAW,
		});
		await saveUnverifiedCallerDetails(d, old, { phone_e164: LINE });
		await lineOwnerConfirms(d, "3");
		const own: Phone = {
			e164: null,
			ownership: null,
			e164_confirmed: false,
			raw: RAW,
			raw_confirmed: true,
		};
		expect(await phoneOfCall(d, old)).toEqual(own);
		await saveUnverifiedCallerDetails(d, old, { phone_raw: SECOND_RAW });
		expect(await phoneOfCall(d, old), "still protected").toEqual(own);
		await expectNoOrphanMarker(d);
	});

	// HR-1 case 4: the confirmed N takes the raw slot with its own confirmation; the unconfirmed
	// raw number leaves the contact record (it stays in its call's transcript).
	test("OP-36 regression pin: the old contact's own UNCONFIRMED raw number (its stated E.164 confirmed) gives way to the CONFIRMED moved number, which stays confirmed and protected (superseded by HR-1, 2026-11-17)", async () => {
		const d = await createTestDeps();
		deps = d;
		const old = await callFrom(d, "pc-r6-move-4");
		await saveUnverifiedCallerDetails(d, old, {
			full_name: "Ana Lima",
			phone_raw: KEPT_DIGITS,
		});
		await saveConfirmedCallerDetails(d, old, { phone_e164: LINE });
		await lineOwnerConfirms(d, "4");
		const moved: Phone = {
			e164: null,
			ownership: null,
			e164_confirmed: false,
			raw: LINE,
			raw_confirmed: true,
		};
		expect(await phoneOfCall(d, old)).toEqual(moved);
		expect(await withdrawCallPhone(d, old, [LINE_DIGITS])).toBe(false);
		expect(await phoneOfCall(d, old), "protected").toEqual(moved);
		await expectNoOrphanMarker(d);
	});
});

describe("OP-36: erasure clears the marker with the number", () => {
	for (const how of ["given as raw", "moved by the line owner"] as const)
		test(`OP-36 regression pin: a confirmed raw number (${how}), then the contact's data is deleted: no number and no marker remain`, async () => {
			const d = await createTestDeps();
			deps = d;
			const mine = await callFrom(d, `pc-r6-erase-${how.length}`);
			if (how === "given as raw")
				await saveConfirmedCallerDetails(d, mine, {
					full_name: "Ana Lima",
					phone_raw: RAW,
				});
			else {
				await saveConfirmedCallerDetails(d, mine, {
					full_name: "Ana Lima",
					phone_e164: LINE,
				});
				const owner = await callFrom(d, "pc-r6-erase-owner", LINE);
				await saveConfirmedCallerDetails(d, owner, { phone_e164: LINE });
			}
			expect(
				(await phoneOfCall(d, mine)).raw_confirmed,
				"confirmed (precondition)",
			).toBe(true);
			const [call] = await d.db
				.select({ contact: calls.contactId })
				.from(calls)
				.where(eq(calls.id, mine));
			const erased = await deleteContactData(d, call?.contact ?? "", "owner");
			expect(erased.ok, "erased").toBe(true);
			const [row] = await d.db
				.select()
				.from(contacts)
				.where(eq(contacts.id, call?.contact ?? ""));
			expect({
				raw: row?.phoneRaw,
				marker: row?.phoneRawVerifiedAt ?? null,
			}).toEqual({ raw: null, marker: null });
			await expectNoOrphanMarker(d);
		});
});
