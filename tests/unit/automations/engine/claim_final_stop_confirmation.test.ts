import { describe, expect, it } from "vitest";
import { planClaim } from "../../../../src/domain/automations/engine/claim.js";
import {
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
	PHONE_B,
	planOf,
	sendsOf,
} from "../../../support/claim_world.js";
import {
	addMs,
	at,
	event,
	expectedKey,
	hours,
	minutes,
	type Obj,
	OTHER_CONTACT_ID,
} from "./fixtures.js";

/*
 * FOR BOBBY AND COUNSEL TO CHECK. Review round 3 (the last round), ruling 5 of 2026-11-21
 * (finding CLM-17) and the mutation gaps M04, M05, M42 and M44: contract C11 as amended.
 * Like the other STOP confirmation files, this whole file is a ruling the owner and
 * counsel may change; it can be dropped or rewritten alone.
 *
 *   (a) already_sent when history holds ANY keyword_answer row whose subject is this
 *       STOP's id, whatever its contact or key, blocking (sent, skipped, dead) or in
 *       flight; decided before confirmation_not_configured (M42);
 *   (b) the skip opted_back_in for a later opt_in for the address, recorded by now;
 *   (c) a STOP dated after now within STOP_CLOCK_TOLERANCE_MS is waited for
 *       (claim_review_stop_confirmation.test.ts, re-frozen);
 *   (d) the configured template id is text after trimming: blank is not configured;
 *   a confirmation not yet due waits for its own due_at (M04, M05); a blank required fact
 *   is missing (M44); a STOP replayed under a NEW event id gets its own confirmation
 *   (counsel's question, left as it is).
 *
 * Wrong implementations these cases kill:
 *   F1 "once" per contact (the row's own key only): a second contact sharing the number,
 *      or a row under another key, confirms one STOP twice;
 *   F2 any keyword_answer row counted (another STOP's, or a failed or cancelled one that
 *      delivered nothing);
 *   F3 "you are unsubscribed" after the person opted back in; or an opt-in not yet
 *      recorded, earlier than the STOP, or for another number, taken as one;
 *   F4 a blank configured id taken as configured, or the configured id compared untrimmed;
 *   M04 a confirmation not yet due sent; M05 its wait rescheduled to now;
 *   M42 the configuration checked before already_sent; M44 a blank fact counted present.
 */

const plan = (claim: ClaimObj) => planOf(planClaim, claim);
const STOP_AT = (claim: ClaimObj): string =>
	String((claim.facts.events[0] as Obj).at);

function expectSkip(claim: ClaimObj, reason: string, tasks: string[] = []) {
	const result = plan(claim);
	expect(sendsOf(result)).toEqual([]);
	expect(dispositions(result)).toEqual([{ kind: "skip", reason }]);
	expect(ownerTasksOf(result).map((t) => t.reason)).toEqual(tasks);
}

function expectSent(claim: ClaimObj): void {
	const result = plan(claim);
	expect(sendsOf(result)).toHaveLength(1);
	expect(ownerTasksOf(result)).toEqual([]);
}

/** A keyword_answer row of history: another row's confirmation of some STOP. */
function confirmationRow(status: string, overrides: Obj = {}): Obj {
	return {
		idempotency_key: expectedKey({
			trigger_id: STOP_CONFIRMATION_TRIGGER_ID,
			contact_id: OTHER_CONTACT_ID,
			subject_id: CONFIRMED_STOP_ID,
			occurrence: "stop_confirmation",
		}),
		trigger_id: STOP_CONFIRMATION_TRIGGER_ID,
		contact_id: OTHER_CONTACT_ID,
		subject_id: CONFIRMED_STOP_ID,
		address: PHONE_A,
		at: addMs("2026-11-16T17:00:00.000Z", -minutes(1)),
		status,
		...overrides,
	};
}

describe("C11 (ruling 5 a): one confirmation per STOP, whatever row asks", () => {
	/* Kills F1. */
	it.each([
		"sent",
		"skipped",
		"dead",
		"queued",
		"leased",
		"pending_approval",
		"approved",
	])(
		"another contact's confirmation of this STOP that is %s makes this one already_sent",
		(status) => {
			const claim = confirmationClaim();
			claim.facts.history.push(confirmationRow(status));
			expectSkip(claim, "already_sent");
		},
	);

	it("a row of this STOP under any other key is enough, whatever its contact", () => {
		const claim = confirmationClaim();
		claim.facts.history.push(
			confirmationRow("sent", {
				idempotency_key: "fu1:somebody-else-entirely",
				contact_id: "not-a-contact-we-know",
			}),
		);
		expectSkip(claim, "already_sent");
	});

	/* Kills F2. */
	it.each([
		["failed (it delivered nothing)", confirmationRow("failed")],
		["cancelled", confirmationRow("cancelled")],
		["another STOP's", confirmationRow("sent", { subject_id: "stop-event-2" })],
		[
			"another trigger's, naming this STOP",
			confirmationRow("sent", { trigger_id: "missed_call" }),
		],
	] as const)("a confirmation row that is %s does not count", (_, row) => {
		const claim = confirmationClaim();
		claim.facts.history.push(row);
		expectSent(claim);
	});

	/* Kills M42: a replayed row of a confirmed STOP raises no configuration task. */
	it.each([
		[
			"its own row was sent",
			(c: ClaimObj) => c.facts.history.push(ownHistoryRow(c, "sent")),
		],
		[
			"another contact's row was sent",
			(c: ClaimObj) => c.facts.history.push(confirmationRow("sent")),
		],
	] as const)(
		"when %s it is already_sent even when unconfigured",
		(_, confirmed) => {
			for (const configured of [undefined, "", "   "]) {
				const claim = confirmationClaim();
				confirmed(claim);
				if (configured === undefined)
					delete claim.facts.business[STOP_CONFIRMATION_TEMPLATE_FIELD];
				else
					claim.facts.business[STOP_CONFIRMATION_TEMPLATE_FIELD] = configured;
				expectSkip(claim, "already_sent");
			}
		},
	);
});

describe("C11 (ruling 5 b): opted back in", () => {
	/* Kills F3. */
	it.each([
		["from the number itself", PHONE_A],
		["from the number in another form", "+1 (202) 555-0123"],
	] as const)(
		"an opt_in %s after the STOP, recorded by now, is opted_back_in",
		(_, address) => {
			const claim = confirmationClaim();
			claim.facts.events.push(
				event("opt_in", addMs(STOP_AT(claim), 1), { address }),
			);
			expectSkip(claim, "opted_back_in");
		},
	);

	it.each([
		["at the STOP's own instant", 0],
		["before the STOP", -minutes(1)],
		["recorded after now", minutes(2)],
	] as const)("an opt_in %s is not", (_, offset) => {
		const claim = confirmationClaim();
		claim.facts.events.push(
			event("opt_in", addMs(STOP_AT(claim), offset), { address: PHONE_A }),
		);
		expectSent(claim);
	});

	it("an opt_in for the contact's other number is not", () => {
		const claim = confirmationClaim();
		claim.facts.events.push(
			event("opt_in", addMs(STOP_AT(claim), 1), { address: PHONE_B }),
		);
		expectSent(claim);
	});
});

describe("C11 (ruling 5 d): the configured template id is text after trimming", () => {
	/* Kills F4. */
	it.each([
		["", "the approved template"],
		["   ", "the approved template"],
		["\t", "the approved template"],
		[" \t ", "the approved template"],
		/* The review's probe: a blank id beside a message with that same blank id (round 2 sent). */
		["  ", "the same blank id"],
	] as const)(
		"a configured id of %j, with %s on the message, is not configured",
		(blank, which) => {
			const claim = confirmationClaim();
			claim.facts.business[STOP_CONFIRMATION_TEMPLATE_FIELD] = blank;
			if (which === "the same blank id")
				at(claim.facts.candidate, "message").template_id = blank;
			expectSkip(claim, "confirmation_not_configured", [
				"confirmation_not_configured",
			]);
		},
	);

	it("a configured id padded with spaces is that id", () => {
		const claim = confirmationClaim();
		claim.facts.business[STOP_CONFIRMATION_TEMPLATE_FIELD] =
			`  ${CONFIRMATION_TEMPLATE_ID}\t`;
		expectSent(claim);
	});
});

describe("C11 (M04, M05, M44): the due time, and blank facts", () => {
	/* Kills M04 and M05. */
	it.each([
		["a millisecond", 1],
		["an hour", hours(1)],
	] as const)(
		"a confirmation due %s ahead is rescheduled to its own due_at",
		(_, ahead) => {
			const claim = confirmationClaim();
			const due = addMs(claim.now, ahead);
			claim.facts.candidate.due_at = due;
			const result = plan(claim);
			expect(result.effects).toEqual([
				{ kind: "reschedule", not_before: due, reason: "not_due" },
			]);
		},
	);

	/* Kills M44. */
	it.each(["", " ", "\t", "  \t  "])(
		"a required fact of %j is missing_fact",
		(blank) => {
			const claim = confirmationClaim();
			const message = at(claim.facts.candidate, "message");
			message.required_facts = ["business_phone"];
			message.facts = { business_phone: blank };
			expectSkip(claim, "missing_fact");
		},
	);

	it("a required fact with words is present", () => {
		const claim = confirmationClaim();
		const message = at(claim.facts.candidate, "message");
		message.required_facts = ["business_phone"];
		message.facts = { business_phone: "the office line" };
		expectSent(claim);
	});
});

describe("C11 (ruling 5, counsel's question): a replay under a new event id", () => {
	it("a second STOP event from the number, under a new id, gets its own confirmation", () => {
		const claim = confirmationClaim();
		const first = structuredClone(claim.facts.events[0] as Obj);
		first.id = "stop-event-0";
		first.at = addMs(STOP_AT(claim), -minutes(2));
		claim.facts.events.unshift(first);
		claim.facts.history.push(
			confirmationRow("sent", {
				subject_id: "stop-event-0",
				contact_id: claim.row.contact_id,
			}),
		);
		expectSent(claim);
	});
});
