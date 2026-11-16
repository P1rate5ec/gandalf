import { describe, expect, it } from "vitest";
import {
	CROSS_FUNCTION_EXEMPT_TRIGGERS,
	checkCaps,
} from "../../../../src/domain/automations/engine/caps.js";
import {
	addMs,
	CONTACT_ID,
	historyRecord,
	minutes,
	NOW,
	OTHER_SUBJECT_ID,
	OWNER_CONTACT_ID,
	OWNER_PHONE,
	PHONE_A,
	SUBJECT_ID,
} from "./fixtures.js";

/*
 * caps.ts, second round (coordinator's rulings A1 and S5 of 2026-11-16, after the
 * security review; caps.test.ts states the rest):
 *   A1: the history statuses include the queue's "skipped" (never counted as a send or
 *     an attempt, like "cancelled") and "dead" (counted, like "failed").
 *   S5: CROSS_FUNCTION_EXEMPT_TRIGGERS = ["conversation_reply", "keyword_answer",
 *     "owner_alert"] (frozen). A history row is left out of the cross-function count
 *     only when its trigger_id is one of these; its free-text purpose is never read.
 */

function check(history: unknown[], overrides: Record<string, unknown> = {}) {
	return checkCaps({
		trigger_id: "missed_call",
		contact_id: CONTACT_ID,
		subject_id: SUBJECT_ID,
		address: PHONE_A,
		history,
		settings: { caps: { missed_call: { per_trigger_per_day: 50 } } },
		now: NOW,
		...overrides,
	});
}

function alert(history: unknown[]) {
	return checkCaps({
		trigger_id: "owner_alert",
		contact_id: OWNER_CONTACT_ID,
		subject_id: SUBJECT_ID,
		address: OWNER_PHONE,
		history,
		settings: {},
		now: NOW,
	});
}

const attempt = (n: number, status: string) =>
	historyRecord({
		idempotency_key: `fu1:attempt${n}`,
		trigger_id: "owner_alert",
		contact_id: OWNER_CONTACT_ID,
		subject_id: SUBJECT_ID,
		address: OWNER_PHONE,
		at: addMs(NOW, -minutes(5 * n)),
		status,
	});

describe("caps, round 2: the queue's skipped and dead rows (ruling A1)", () => {
	it("A1: a skipped row is never counted as a send; a dead row is counted like a failed one", () => {
		expect(check([historyRecord({ status: "skipped" })])).toEqual({ ok: true });
		expect(check([historyRecord({ status: "dead" })])).toEqual({
			ok: false,
			reason: "cap_reached",
			cap: "per_contact_per_day",
		});
		expect(
			check([
				historyRecord({
					trigger_id: "review_after_completion",
					subject_id: OTHER_SUBJECT_ID,
					status: "skipped",
				}),
			]),
		).toEqual({ ok: true });
	});

	it("A1: for the owner alert a skipped attempt is no attempt; a dead attempt is one", () => {
		expect(alert([1, 2, 3, 4].map((n) => attempt(n, "skipped")))).toEqual({
			ok: true,
		});
		expect(alert([1, 2, 3].map((n) => attempt(n, "dead")))).toEqual({
			ok: false,
			reason: "attempt_limit_reached",
			cap: "max_sends_per_trigger",
		});
		expect(
			alert([attempt(1, "dead"), attempt(2, "skipped"), attempt(3, "sent")]),
		).toEqual({ ok: true });
	});
});

describe("caps, round 2: exemptions from the one-a-day cap by trusted trigger id (ruling S5)", () => {
	it("S5: lists exactly the exempt trigger ids, frozen", () => {
		expect([...CROSS_FUNCTION_EXEMPT_TRIGGERS]).toEqual([
			"conversation_reply",
			"keyword_answer",
			"owner_alert",
		]);
		expect(Object.isFrozen(CROSS_FUNCTION_EXEMPT_TRIGGERS)).toBe(true);
	});

	it("S5: a row claiming an exempt purpose in its label is counted; a row of an exempt trigger is not, whatever its label", () => {
		for (const purpose of [
			"owner_alert",
			"conversation_reply",
			"keyword_answer",
		])
			expect(
				check([
					historyRecord({ trigger_id: "review_after_completion", purpose }),
				]),
				purpose,
			).toEqual({ ok: false, reason: "cap_reached", cap: "cross_function" });
		for (const trigger_id of CROSS_FUNCTION_EXEMPT_TRIGGERS)
			expect(
				check([historyRecord({ trigger_id, purpose: "automation" })]),
				trigger_id,
			).toEqual({ ok: true });
	});
});
