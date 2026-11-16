import { describe, expect, it } from "vitest";
import { checkConsent } from "../../../../src/domain/automations/engine/consent.js";
import {
	addMs,
	CONTACT_ID,
	consentRecord,
	hours,
	NOW,
	PHONE_A,
} from "./fixtures.js";

/*
 * consent.ts, second round (coordinator's rulings S2 and R1 of 2026-11-16, after the
 * security review; consent.test.ts states the rest):
 *   S2: purposes from weakest to strongest are transactional < service < marketing. A
 *     "declined" record of purpose P (same contact, address and channel) defeats every
 *     given record of P AND of every purpose stronger than P recorded at or before it:
 *     declining service defeats service and marketing records; declining a transactional
 *     reply defeats all three; declining marketing defeats marketing only (it does not
 *     withdraw service). A decline with an unreadable or future date defeats every given
 *     record of P and of every stronger purpose.
 *   R1: a given record counts only when its id matches /^[A-Za-z0-9_-]{1,64}$/; any
 *     other id makes the record unreadable (no consent). A decline needs no readable id
 *     to defeat (the reading that sends less).
 */

const NONE = { satisfied: false, record_id: null };

function check(records: unknown, basis = "service_message") {
	return checkConsent({
		basis,
		contact_id: CONTACT_ID,
		address: PHONE_A,
		channel: "sms",
		records,
		now: NOW,
	});
}

const EARLY = "2026-03-01T10:00:00.000Z";
const LATER = "2026-04-01T10:00:00.000Z";
const LATEST = "2026-05-01T10:00:00.000Z";

const given = (purpose: string, recorded_at = EARLY, id = `g-${purpose}`) =>
	consentRecord({ id, purpose, recorded_at });
const declined = (purpose: string, recorded_at: unknown = LATER) =>
	consentRecord({
		id: `d-${purpose}`,
		purpose,
		status: "declined",
		recorded_at: recorded_at as string,
	});

describe("consent, round 2: a decline withdraws its purpose and every stronger one (ruling S2)", () => {
	it("S2: declining service defeats earlier service and marketing records, for a service message and for a marketing send", () => {
		expect(check([given("marketing"), declined("service")])).toEqual(NONE);
		expect(
			check([given("service"), given("marketing"), declined("service")]),
		).toEqual(NONE);
		expect(
			check([given("marketing"), declined("service")], "marketing"),
		).toEqual(NONE);
		expect(
			check([given("marketing", LATEST), declined("service")], "marketing"),
		).toEqual({ satisfied: true, record_id: "g-marketing" });
		expect(
			check(
				[given("transactional"), declined("service")],
				"transactional_reply",
			),
		).toEqual({ satisfied: true, record_id: "g-transactional" });
	});

	it("S2: declining a transactional reply defeats all three purposes recorded before it", () => {
		for (const purpose of ["transactional", "service", "marketing"])
			expect(
				check(
					[given(purpose), declined("transactional")],
					"transactional_reply",
				),
				purpose,
			).toEqual(NONE);
		expect(
			check(
				[given("service", LATEST), declined("transactional")],
				"transactional_reply",
			),
		).toEqual({ satisfied: true, record_id: "g-service" });
	});

	it("S2: declining marketing still does not withdraw service, while it defeats marketing", () => {
		expect(check([given("service"), declined("marketing")])).toEqual({
			satisfied: true,
			record_id: "g-service",
		});
		expect(check([given("marketing"), declined("marketing")])).toEqual(NONE);
		expect(check([given("marketing"), declined("service")])).toEqual(NONE);
	});

	it("S2: a decline with an unreadable or future date defeats every given record of its purpose and of every stronger one", () => {
		for (const at of ["garbage", addMs(NOW, hours(5)), null]) {
			expect(
				check([given("marketing", LATEST), declined("service", at)]),
				String(at),
			).toEqual(NONE);
			expect(
				check(
					[given("service", LATEST), declined("transactional", at)],
					"transactional_reply",
				),
				String(at),
			).toEqual(NONE);
		}
	});
});

describe("consent, round 2: only a safe record id is ever relied on (ruling R1)", () => {
	const UNSAFE = [
		"c\u{1b}[31m",
		"<b>consent</b>",
		"id\nnext",
		"+15555550123",
		"x".repeat(65),
		"has space",
		"a.b",
		"caf\u{e9}",
		"id;drop",
	];

	it("R1: a given record whose id is not a safe identifier is no consent; a valid record beside it still counts", () => {
		for (const id of UNSAFE) {
			expect(check([consentRecord({ id })]), JSON.stringify(id)).toEqual(NONE);
			expect(
				check([
					consentRecord({ id: "older-1", recorded_at: EARLY }),
					consentRecord({ id, recorded_at: LATEST }),
				]),
				JSON.stringify(id),
			).toEqual({ satisfied: true, record_id: "older-1" });
		}
		for (const id of ["x".repeat(64), "A_b-9", "0"])
			expect(check([consentRecord({ id })]), id).toEqual({
				satisfied: true,
				record_id: id,
			});
	});

	it("R1: a decline whose id is unreadable still defeats (the reading that sends less)", () => {
		for (const id of [...UNSAFE, "", 7, null]) {
			expect(
				check([
					given("service"),
					consentRecord({
						id: id as string,
						purpose: "service",
						status: "declined",
						recorded_at: LATER,
					}),
				]),
				JSON.stringify(id),
			).toEqual(NONE);
		}
		expect(check([consentRecord({ id: "<b>x</b>" })])).toEqual(NONE);
	});
});
