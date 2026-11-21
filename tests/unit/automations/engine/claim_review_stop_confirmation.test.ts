import { describe, expect, it } from "vitest";
import { planClaim } from "../../../../src/domain/automations/engine/claim.js";
import {
	MAX_CLAIMS,
	STOP_CONFIRMATION_MAX_AGE_MS,
	STOP_CONFIRMATION_OCCURRENCE,
	STOP_CONFIRMATION_TEMPLATE_FIELD,
	STOP_CONFIRMATION_TRIGGER_ID,
} from "../../../../src/domain/automations/engine/claim_contract.js";
import {
	type ClaimObj,
	CONFIRMATION_TEMPLATE_ID,
	CONFIRMED_STOP_ID,
	confirmationClaim,
	dispositions,
	ownerTasksOf,
	ownHistoryRow,
	PHONE_A,
	planOf,
	sendsOf,
} from "../../../support/claim_world.js";
import {
	addMs,
	CONTACT_ID,
	event,
	hours,
	minutes,
	NOW,
	type Obj,
} from "./fixtures.js";

/*
 * FOR BOBBY AND COUNSEL TO CHECK. Review round 2, ruling 3 (finding CLM-3): contract C11
 * as amended on 2026-11-21. Like claim_stop_confirmation.test.ts, the whole of this file
 * is a ruling the owner and counsel may still change (the 24 hours above all, and
 * whether one confirmation per STOP event is right when a person sends STOP many times:
 * review open question 1). It can be dropped or rewritten alone; nothing else depends on
 * it but the helper confirmationClaim in tests/support/claim_world.ts.
 *
 * The first round's C11 confirmed a STOP whenever the row's key had not been sent, with
 * any approved template, at any time. Ruling 3 narrows it:
 *   - at most ONCE per opt-out event: the candidate's occurrence is the contract constant
 *     STOP_CONFIRMATION_OCCURRENCE, so the key is fixed by (contact, STOP event id) and by
 *     nothing the row supplies; a row for the same STOP under any other occurrence is the
 *     skip row_mismatch;
 *   - only the template id that configuration names for this purpose
 *     (business[STOP_CONFIRMATION_TEMPLATE_FIELD]); absent (or not text, or empty): no
 *     send and an owner task (confirmation_not_configured); another id:
 *     template_not_approved;
 *   - facts required as for any send (missing_fact; unreadable lists invalid_input);
 *   - only within STOP_CONFIRMATION_MAX_AGE_MS (24 hours) of the STOP being recorded and
 *     never after the candidate's latest_at (window_passed).
 * And two surviving mutants of the first round (CLM-7): R44, a STOP dated after the claim
 * instant is confirmed; R45, several events carrying the STOP's id are accepted.
 *
 * Wrong implementations these cases kill:
 *   S1 the key alone enforces "once" (the implementation at edcb2b5: a second row under
 *      another occurrence sends again, and a third);
 *   S2 any approved template is sent (a promotion to a person who has just opted out);
 *   S3 the required facts not read;
 *   S4 the STOP's age or the candidate's latest_at not read;
 *   S5 a missing configuration skipped silently (no owner task).
 */

const plan = (claim: ClaimObj) => planOf(planClaim, claim);

function expectSkip(claim: ClaimObj, reason: string): void {
	const result = plan(claim);
	expect(sendsOf(result)).toEqual([]);
	expect(dispositions(result)).toEqual([{ kind: "skip", reason }]);
	expect(result.decision).toBeNull();
}

function expectSent(claim: ClaimObj): void {
	const result = plan(claim);
	expect(sendsOf(result)).toHaveLength(1);
	expect(ownerTasksOf(result)).toEqual([]);
}

function message(claim: ClaimObj): Obj {
	return claim.facts.candidate.message as Obj;
}

describe("C11 amended: the constants", () => {
	it("one occurrence, one configured template field, 24 hours", () => {
		expect(STOP_CONFIRMATION_TRIGGER_ID).toBe("keyword_answer");
		expect(STOP_CONFIRMATION_OCCURRENCE).toBe("stop_confirmation");
		expect(STOP_CONFIRMATION_TEMPLATE_FIELD).toBe(
			"stop_confirmation_template_id",
		);
		expect(STOP_CONFIRMATION_MAX_AGE_MS).toBe(24 * 60 * 60 * 1000);
	});

	it("the builder's claim is confirmed (the fixture itself)", () => {
		expectSent(confirmationClaim());
	});
});

describe("C11 amended: at most once per STOP event (S1)", () => {
	/* The review's probe: a second row for the same STOP, the first already sent. */
	it.each([
		"stop_confirmation_2",
		"again",
		"STOP_CONFIRMATION",
		" stop_confirmation",
		"stop_confirmation ",
	])(
		"a row for the same STOP under the occurrence %j is not sent, whether or not the first went",
		(occurrence) => {
			const claim = confirmationClaim({ occurrence });
			expectSkip(claim, "row_mismatch");
			const first = confirmationClaim();
			claim.facts.history.push(ownHistoryRow(first, "sent"));
			expectSkip(claim, "row_mismatch");
		},
	);

	it("the one row for the STOP, once its confirmation is sent, is not sent again", () => {
		const claim = confirmationClaim();
		claim.facts.history = [
			ownHistoryRow(claim, "leased"),
			ownHistoryRow(claim, "sent"),
		];
		expectSkip(claim, "already_sent");
	});

	it("a failed or cancelled confirmation attempt under its key is retried (ruling 6 with C11)", () => {
		for (const status of ["failed", "cancelled"]) {
			const claim = confirmationClaim();
			claim.facts.history = [
				ownHistoryRow(claim, "leased"),
				ownHistoryRow(claim, status),
			];
			expectSent(claim);
		}
	});

	/* Kills R45: two events under the STOP's id name no one STOP. */
	it("two events carrying the STOP's id: stop_not_found", () => {
		const claim = confirmationClaim();
		claim.facts.events.push(
			event("stop_keyword", addMs(NOW, -minutes(2)), {
				id: CONFIRMED_STOP_ID,
				address: PHONE_A,
			}),
		);
		expectSkip(claim, "stop_not_found");
	});

	it("past MAX_CLAIMS the confirmation is dead with its owner task, like any row (C7)", () => {
		const claim = confirmationClaim();
		claim.row.claims = MAX_CLAIMS + 1;
		const result = plan(claim);
		expect(sendsOf(result)).toEqual([]);
		expect(dispositions(result)).toEqual([
			{ kind: "dead", reason: "claim_limit" },
		]);
		expect(ownerTasksOf(result)).toHaveLength(1);
	});
});

describe("C11 amended: only the configured confirmation template (S2, S5)", () => {
	it.each([
		["a promotion, approved", "tpl_announcement_run_promo"],
		["the configured id in capitals", "TPL_STOP_CONFIRMATION"],
		["the configured id with a space", `${CONFIRMATION_TEMPLATE_ID} `],
	] as const)("a message on %s is template_not_approved, no task", (_, id) => {
		const claim = confirmationClaim();
		message(claim).template_id = id;
		message(claim).template_approved = true;
		expectSkip(claim, "template_not_approved");
		expect(ownerTasksOf(plan(claim))).toEqual([]);
	});

	/* Kills S5. */
	it.each([
		["absent", undefined],
		["null", null],
		["empty", ""],
		["not text", 7],
	] as const)(
		"the configured template is %s: nothing is sent, and the owner is told",
		(_, value) => {
			const claim = confirmationClaim();
			const business = claim.facts.business as Record<string, unknown>;
			if (value === undefined)
				delete business[STOP_CONFIRMATION_TEMPLATE_FIELD];
			else business[STOP_CONFIRMATION_TEMPLATE_FIELD] = value;
			const result = plan(claim);
			expect(sendsOf(result)).toEqual([]);
			expect(dispositions(result)).toEqual([
				{ kind: "skip", reason: "confirmation_not_configured" },
			]);
			expect(ownerTasksOf(result)).toEqual([
				{
					kind: "owner_task",
					urgency: "normal",
					reason: "confirmation_not_configured",
					detail: "confirmation_not_configured",
					dedupe_key: `claim:${STOP_CONFIRMATION_TRIGGER_ID}:subject:${CONFIRMED_STOP_ID}:confirmation_not_configured`,
					trigger_id: STOP_CONFIRMATION_TRIGGER_ID,
					contact_id: CONTACT_ID,
					subject_id: CONFIRMED_STOP_ID,
				},
			]);
		},
	);

	it("another configured id is honoured exactly: the message on it is sent", () => {
		const claim = confirmationClaim();
		claim.facts.business[STOP_CONFIRMATION_TEMPLATE_FIELD] = "tpl_stop_v2";
		message(claim).template_id = "tpl_stop_v2";
		expectSent(claim);
	});
});

describe("C11 amended: facts required as for any send (S3)", () => {
	it("a required fact that is missing: missing_fact", () => {
		const claim = confirmationClaim();
		message(claim).required_facts = ["business_phone"];
		message(claim).facts = {};
		expectSkip(claim, "missing_fact");
	});

	it("the required fact given: sent", () => {
		const claim = confirmationClaim();
		message(claim).required_facts = ["business_phone"];
		message(claim).facts = { business_phone: "the office line" };
		expectSent(claim);
	});

	it.each([
		["required_facts that is not a list", { required_facts: 5 }],
		["facts that are not a record", { facts: "x" }],
		["both", { required_facts: 5, facts: "x" }],
	] as const)("%s: invalid_input", (_, change) => {
		const claim = confirmationClaim();
		Object.assign(message(claim), change);
		expectSkip(claim, "invalid_input");
	});
});

describe("C11 amended: only within 24 hours of the STOP and never after latest_at (S4, R44)", () => {
	function stopAt(at: string): ClaimObj {
		return confirmationClaim({ stopAt: at });
	}

	it("a STOP recorded exactly 24 hours ago is still confirmed", () => {
		expectSent(stopAt(addMs(NOW, -STOP_CONFIRMATION_MAX_AGE_MS)));
	});

	it.each([
		["24 hours and a millisecond", STOP_CONFIRMATION_MAX_AGE_MS + 1],
		["25 hours", hours(25)],
		["400 days", hours(24 * 400)],
	] as const)("a STOP recorded %s ago is window_passed", (_, age) => {
		expectSkip(stopAt(addMs(NOW, -age)), "window_passed");
	});

	/*
	 * Kills R44. Re-frozen 2026-11-21 (review round 3, ruling 5 c, CLM-17; FOR COUNSEL):
	 * this was "a STOP dated a millisecond / five minutes after the claim instant is not
	 * found", both expectSkip(claim, "stop_not_found"). A STOP dated after now by at most
	 * STOP_CLOCK_TOLERANCE_MS (5 minutes: the inbound writer's clock ahead of the
	 * worker's) is waited for, to its own instant; one later than that is still not found.
	 */
	it.each([
		["a millisecond", 1],
		["five minutes", minutes(5)],
	] as const)(
		"a STOP dated %s after the claim instant is waited for: a reschedule to its instant",
		(_, ahead) => {
			const claim = confirmationClaim();
			(claim.facts.events[0] as Obj).at = addMs(NOW, ahead);
			const result = plan(claim);
			expect(result.effects).toEqual([
				{
					kind: "reschedule",
					not_before: addMs(NOW, ahead),
					reason: "not_due",
				},
			]);
			expect(result.decision).toBeNull();
		},
	);

	it("a STOP dated five minutes and a millisecond after the claim instant is not found", () => {
		const claim = confirmationClaim();
		(claim.facts.events[0] as Obj).at = addMs(NOW, minutes(5) + 1);
		expectSkip(claim, "stop_not_found");
	});

	it("latest_at passed thirty minutes ago: window_passed", () => {
		const claim = confirmationClaim();
		claim.facts.candidate.latest_at = addMs(NOW, -minutes(30));
		expectSkip(claim, "window_passed");
	});

	it("latest_at at the claim instant, or later: sent", () => {
		for (const latest of [NOW, addMs(NOW, hours(1))]) {
			const claim = confirmationClaim();
			claim.facts.candidate.latest_at = latest;
			expectSent(claim);
		}
	});
});
