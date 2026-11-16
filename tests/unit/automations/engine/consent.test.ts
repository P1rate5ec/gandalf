import { describe, expect, it } from "vitest";
import {
	CONSENT_PURPOSES,
	checkConsent,
	purposesFor,
} from "../../../../src/domain/automations/engine/consent.js";
import {
	addMs,
	CONTACT_ID,
	consentRecord,
	hours,
	NOW,
	OTHER_CONTACT_ID,
	PHONE_A,
	PHONE_B,
} from "./fixtures.js";

/*
 * consent.ts (spec E-04, E-18; registry `consent.basis`):
 *   CONSENT_PURPOSES = ["transactional", "service", "marketing"] (frozen)
 *   purposesFor(basis: unknown): readonly purpose[]
 *     transactional_reply -> transactional, service, marketing
 *     service_message     -> service, marketing
 *     marketing           -> marketing only (a marketing send never rides on a weaker basis)
 *     anything else (owner_internal, inbound_call, junk) -> [] (no customer record satisfies it)
 *   checkConsent({ basis, contact_id, address, channel, records, now }: all unknown)
 *     -> { satisfied: boolean; record_id: string | null }
 * A record satisfies when it is a plain object with own fields: id (non-empty string),
 * contact_id, address and channel equal to the send's, purpose one the basis accepts,
 * status "given", recorded_at a valid instant not after now, revoked_at null or absent
 * (ANY other value revokes it), expires_at null, absent or a valid instant after now.
 * A "declined" record for the same contact, address, channel and purpose recorded at or
 * after a given record defeats it; a decline with an invalid or future date defeats every
 * given record of its purpose. Several satisfying: the latest recorded_at wins, ties go
 * to the earliest in the list. Malformed input of any kind: not satisfied, never throws.
 */

const NONE = { satisfied: false, record_id: null };

function check(records: unknown, overrides: Record<string, unknown> = {}) {
	return checkConsent({
		basis: "service_message",
		contact_id: CONTACT_ID,
		address: PHONE_A,
		channel: "sms",
		records,
		now: NOW,
		...overrides,
	});
}

describe("consent: which record satisfies which basis (E-04, E-18)", () => {
	it("E-18: lists the three purposes, frozen", () => {
		expect([...CONSENT_PURPOSES]).toEqual([
			"transactional",
			"service",
			"marketing",
		]);
		expect(Object.isFrozen(CONSENT_PURPOSES)).toBe(true);
	});

	it("E-18: maps each basis to the purposes that satisfy it, stronger covering weaker, never the reverse", () => {
		expect([...purposesFor("transactional_reply")].sort()).toEqual([
			"marketing",
			"service",
			"transactional",
		]);
		expect([...purposesFor("service_message")].sort()).toEqual([
			"marketing",
			"service",
		]);
		expect([...purposesFor("marketing")]).toEqual(["marketing"]);
		for (const basis of [
			"owner_internal",
			"inbound_call",
			"",
			"__proto__",
			"constructor",
			null,
			4,
			{},
		])
			expect([...purposesFor(basis)], String(basis)).toEqual([]);
	});

	it("E-18: a marketing send needs a marketing record; a service or transactional record does not do", () => {
		for (const purpose of ["service", "transactional"])
			expect(
				check([consentRecord({ purpose })], { basis: "marketing" }),
				purpose,
			).toEqual(NONE);
		expect(
			check([consentRecord({ purpose: "marketing" })], { basis: "marketing" }),
		).toEqual({
			satisfied: true,
			record_id: "consent-1",
		});
	});

	it("E-04: a service message is satisfied by a service or marketing record, not a transactional one", () => {
		expect(check([consentRecord({ purpose: "service" })]).satisfied).toBe(true);
		expect(check([consentRecord({ purpose: "marketing" })]).satisfied).toBe(
			true,
		);
		expect(check([consentRecord({ purpose: "transactional" })])).toEqual(NONE);
	});

	it("E-04: a transactional reply is satisfied by any of the three purposes", () => {
		for (const purpose of ["transactional", "service", "marketing"])
			expect(
				check([consentRecord({ purpose })], { basis: "transactional_reply" })
					.satisfied,
				purpose,
			).toBe(true);
	});

	it("E-04: no record, no send; owner_internal and inbound_call are never satisfied by a customer record", () => {
		expect(check([])).toEqual(NONE);
		for (const basis of ["owner_internal", "inbound_call"])
			for (const purpose of ["transactional", "service", "marketing"])
				expect(check([consentRecord({ purpose })], { basis })).toEqual(NONE);
	});
});

describe("consent: the record must cover this send", () => {
	it("E-04: a record for another address, contact or channel does not cover the send (a contact with two numbers)", () => {
		expect(check([consentRecord({ address: PHONE_B })])).toEqual(NONE);
		expect(check([consentRecord({ contact_id: OTHER_CONTACT_ID })])).toEqual(
			NONE,
		);
		expect(check([consentRecord({ channel: "email" })])).toEqual(NONE);
		expect(check([consentRecord()], { address: PHONE_B })).toEqual(NONE);
		expect(
			check([
				consentRecord({ address: PHONE_B, id: "b" }),
				consentRecord({ id: "a" }),
			]),
		).toEqual({ satisfied: true, record_id: "a" });
	});

	it("E-04: only status 'given' satisfies", () => {
		for (const status of [
			"declined",
			"disclosed",
			"GIVEN",
			"given ",
			"",
			null,
			true,
		])
			expect(check([consentRecord({ status })]), String(status)).toEqual(NONE);
	});

	it("E-18: revocation: any non-null revoked_at revokes, past, future or unreadable", () => {
		for (const revoked_at of [
			addMs(NOW, -hours(1)),
			addMs(NOW, hours(24)),
			"not a date",
			"",
			0,
			false,
		])
			expect(
				check([consentRecord({ revoked_at })]),
				String(revoked_at),
			).toEqual(NONE);
		const absent = consentRecord();
		delete absent.revoked_at;
		expect(check([absent]).satisfied).toBe(true);
	});

	it("E-18: expiry: an expired record or an unreadable expiry is no consent; a later expiry or none is fine", () => {
		expect(check([consentRecord({ expires_at: addMs(NOW, -1) })])).toEqual(
			NONE,
		);
		expect(check([consentRecord({ expires_at: NOW })])).toEqual(NONE);
		expect(
			check([consentRecord({ expires_at: "2026-02-30T00:00:00Z" })]),
		).toEqual(NONE);
		expect(check([consentRecord({ expires_at: 12 })])).toEqual(NONE);
		expect(
			check([consentRecord({ expires_at: addMs(NOW, 1) })]).satisfied,
		).toBe(true);
		const absent = consentRecord();
		delete absent.expires_at;
		expect(check([absent]).satisfied).toBe(true);
	});

	it("E-04: a record dated in the future, or with an invalid date, is no consent", () => {
		for (const recorded_at of [
			addMs(NOW, 1),
			addMs(NOW, hours(48)),
			"2026-02-30T10:00:00Z",
			"2026-11-16T10:00:00",
			"2026-11-16",
			"yesterday",
			"",
			null,
			1_794_000_000_000,
		])
			expect(
				check([consentRecord({ recorded_at })]),
				String(recorded_at),
			).toEqual(NONE);
		expect(check([consentRecord({ recorded_at: NOW })]).satisfied).toBe(true);
		expect(
			check([consentRecord({ recorded_at: "2026-11-16T12:00:00-05:00" })])
				.satisfied,
		).toBe(true);
	});

	it("E-04: a later decline of the same purpose defeats an earlier given record; an earlier decline does not", () => {
		const given = consentRecord({ recorded_at: "2026-03-01T10:00:00.000Z" });
		const laterDecline = consentRecord({
			id: "d",
			status: "declined",
			recorded_at: "2026-04-01T10:00:00.000Z",
		});
		const earlierDecline = consentRecord({
			id: "d",
			status: "declined",
			recorded_at: "2026-02-01T10:00:00.000Z",
		});
		expect(check([given, laterDecline])).toEqual(NONE);
		expect(check([laterDecline, given])).toEqual(NONE);
		expect(check([earlierDecline, given])).toEqual({
			satisfied: true,
			record_id: "consent-1",
		});
		const sameInstant = consentRecord({
			id: "d",
			status: "declined",
			recorded_at: "2026-03-01T10:00:00.000Z",
		});
		expect(check([given, sameInstant])).toEqual(NONE);
	});

	it("E-04: a decline with an unreadable or future date defeats every given record of its purpose (fail closed)", () => {
		const given = consentRecord();
		for (const recorded_at of ["garbage", addMs(NOW, hours(5)), null])
			expect(
				check([
					given,
					consentRecord({ id: "d", status: "declined", recorded_at }),
				]),
				String(recorded_at),
			).toEqual(NONE);
	});

	it("E-18: declining marketing does not withdraw a service record", () => {
		expect(
			check([
				consentRecord({ purpose: "service" }),
				consentRecord({
					id: "d",
					purpose: "marketing",
					status: "declined",
					recorded_at: NOW,
				}),
			]),
		).toEqual({ satisfied: true, record_id: "consent-1" });
	});

	it("E-11: names the record relied on: the latest recorded wins, ties go to the first listed", () => {
		const older = consentRecord({
			id: "older",
			recorded_at: "2026-01-01T00:00:00.000Z",
		});
		const newer = consentRecord({
			id: "newer",
			recorded_at: "2026-06-01T00:00:00.000Z",
		});
		expect(check([older, newer])).toEqual({
			satisfied: true,
			record_id: "newer",
		});
		expect(check([newer, older])).toEqual({
			satisfied: true,
			record_id: "newer",
		});
		const twin = consentRecord({
			id: "twin",
			recorded_at: "2026-06-01T00:00:00.000Z",
		});
		expect(check([newer, twin]).record_id).toBe("newer");
		expect(check([twin, newer]).record_id).toBe("twin");
	});
});

describe("consent: a missing or unparseable record is no consent", () => {
	it("E-04: records with inherited fields, missing fields or wrong types are ignored", () => {
		const inherited = Object.create(consentRecord()) as object;
		expect(check([inherited])).toEqual(NONE);
		for (const field of [
			"id",
			"contact_id",
			"address",
			"channel",
			"purpose",
			"status",
			"recorded_at",
		]) {
			const record = consentRecord();
			delete record[field];
			expect(check([record]), field).toEqual(NONE);
		}
		expect(check([consentRecord({ id: "" })])).toEqual(NONE);
		expect(check([consentRecord({ id: 7 })])).toEqual(NONE);
		expect(
			check([consentRecord({ purpose: "Marketing" })], { basis: "marketing" }),
		).toEqual(NONE);
		expect(check([consentRecord({ purpose: "__proto__" })])).toEqual(NONE);
	});

	it("E-04: input that is not a list, or a send that is not described, is no consent and never throws", () => {
		const throwing = consentRecord();
		Object.defineProperty(throwing, "status", {
			enumerable: true,
			get() {
				throw new Error("unreadable");
			},
		});
		for (const records of [
			null,
			undefined,
			"given",
			1,
			{},
			consentRecord(),
			[null, 3, "x"],
			[throwing],
		]) {
			expect(() => check(records)).not.toThrow();
			expect(check(records)).toEqual(NONE);
		}
		for (const overrides of [
			{ now: "not a date" },
			{ now: null },
			{ address: null },
			{ contact_id: undefined },
			{ channel: 1 },
		] as Record<string, unknown>[])
			expect(check([consentRecord()], overrides)).toEqual(NONE);
		expect(() => checkConsent(null as never)).not.toThrow();
	});

	it("E-04: a valid record among junk still counts; junk never counts", () => {
		expect(check([null, "x", 3, consentRecord()])).toEqual({
			satisfied: true,
			record_id: "consent-1",
		});
	});
});
