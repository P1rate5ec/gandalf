import { describe, expect, it } from "vitest";
import { planClaim } from "../../../../src/domain/automations/engine/claim.js";
import {
	type ClaimObj,
	claimFor,
	dispositions,
	OWNER_ALERT,
	OWNER_PHONE,
	ownHistoryRow,
	PHONE_A,
	planOf,
	sendsOf,
} from "../../../support/claim_world.js";
import {
	addMs,
	at,
	CONTACT_ID,
	expectedKey,
	historyRecord,
	hours,
	minutes,
	NOW,
	type Obj,
	OTHER_CONTACT_ID,
	OTHER_SUBJECT_ID,
	OWNER_CONTACT_ID,
	SUBJECT_ID,
} from "./fixtures.js";

/*
 * Review round 3 (the last round), ruling 9 of 2026-11-21 (finding CLM-20): contract C14.
 * The history the planner hands the engine counts one message once: one idempotency
 * key's rows (its queue row and its outbound row) are one, of the status that blocks
 * most; and a key whose rows hold no transmission (dead or failed only) is not a send for
 * any cap. Done in how the claim builds history; caps.ts is not changed. The claimed
 * row's own rows are still governed by C5 (its own `dead` row is already_sent).
 *
 * Wrong implementations these cases kill:
 *   H1 the round-2 history: rows counted, not messages (an escalation refused at attempt
 *      3, every per-day cap halved);
 *   H2 dead (or failed-only) keys counted as sends: an occurrence that died blocks the
 *      next for good;
 *   H3 the reduction keeping the first or the least blocking row of a key (a sent message
 *      whose later row is dead counted as nothing);
 *   H4 the reduction applied to the claimed row's own key (its dead row no longer
 *      already_sent), or every in-flight row of other keys dropped (queued counts).
 */

const SEQUENCE = "estimate_day_2_5_10";
const plan = (claim: ClaimObj) => planOf(planClaim, claim);

function expectSent(claim: ClaimObj): void {
	expect(sendsOf(plan(claim))).toHaveLength(1);
}

function expectSkip(claim: ClaimObj, reason: string): void {
	const result = plan(claim);
	expect(sendsOf(result)).toEqual([]);
	expect(dispositions(result)).toEqual([{ kind: "skip", reason }]);
}

/** One row of another message of `trigger` (its queue row or its outbound row). */
function rowOf(
	trigger: string,
	occurrence: string,
	at_: string,
	status: string,
	extra: Obj = {},
): Obj {
	const owner = trigger === OWNER_ALERT;
	const contact = String(
		extra.contact_id ?? (owner ? OWNER_CONTACT_ID : CONTACT_ID),
	);
	const subject = String(extra.subject_id ?? SUBJECT_ID);
	return historyRecord({
		idempotency_key: expectedKey({
			trigger_id: trigger,
			contact_id: contact,
			subject_id: subject,
			occurrence,
		}),
		trigger_id: trigger,
		contact_id: contact,
		subject_id: subject,
		address: owner ? OWNER_PHONE : PHONE_A,
		at: at_,
		status,
		...extra,
	});
}
const both = (row: Obj, outbound = "sent"): Obj[] => [
	row,
	{ ...row, status: outbound },
];

function sequenceClaim(): ClaimObj {
	const claim = claimFor(SEQUENCE);
	claim.facts.candidate.occurrence = "day_10";
	claim.row.idempotency_key = expectedKey({
		trigger_id: SEQUENCE,
		contact_id: CONTACT_ID,
		subject_id: SUBJECT_ID,
		occurrence: "day_10",
	});
	claim.facts.history = [ownHistoryRow(claim)];
	return claim;
}
const step = (occurrence: string, ago: number, status = "sent") =>
	rowOf(SEQUENCE, occurrence, addMs(NOW, -hours(ago)), status);

function alertClaim(occurrence: string): ClaimObj {
	const claim = claimFor(OWNER_ALERT);
	claim.facts.candidate.occurrence = occurrence;
	claim.row.idempotency_key = expectedKey({
		trigger_id: OWNER_ALERT,
		contact_id: OWNER_CONTACT_ID,
		subject_id: SUBJECT_ID,
		occurrence,
	});
	claim.facts.history = [ownHistoryRow(claim)];
	return claim;
}
const attempt = (n: number, status = "sent") =>
	rowOf(OWNER_ALERT, `earlier_${n}`, addMs(NOW, -minutes(5 * (n + 1))), status);

describe("C14 (ruling 9 a): one message counts once", () => {
	/* Kills H1: the review's reproduction (max_sends_per_trigger 3). */
	it("the owner alert's third attempt goes when attempts 1 and 2 are each a queue row and an outbound row", () => {
		const claim = alertClaim("attempt_3");
		claim.facts.history.push(...both(attempt(1)), ...both(attempt(2)));
		expectSent(claim);
	});

	it("and its fourth is still refused, however the three earlier ones are recorded", () => {
		const claim = alertClaim("attempt_4");
		claim.facts.history.push(
			...both(attempt(1)),
			...both(attempt(2)),
			...both(attempt(3)),
		);
		expectSkip(claim, "attempt_limit_reached");
	});

	it("a sequence's third step goes when the two earlier ones are each two rows", () => {
		const claim = sequenceClaim();
		claim.facts.history.push(
			...both(step("day_2", 200)),
			...both(step("day_5", 120)),
		);
		expectSent(claim);
	});

	it("a per-trigger daily cap of 2 counts another contact's one message, in two rows, once", () => {
		const claim = claimFor("missed_call");
		claim.facts.settings = {
			caps: { missed_call: { per_trigger_per_day: 2 } },
		};
		claim.facts.history.push(
			...both(
				rowOf("missed_call", "call_1", addMs(NOW, -hours(2)), "sent", {
					contact_id: OTHER_CONTACT_ID,
					subject_id: OTHER_SUBJECT_ID,
					address: "+12025550177",
				}),
			),
		);
		expectSent(claim);
	});
});

describe("C14 (ruling 9 b): a message never transmitted is not a send", () => {
	/* Kills H2. */
	it.each([
		["dead", ["dead"]],
		["failed", ["failed"]],
		["failed, then dead", ["failed", "dead"]],
	] as const)(
		"a sequence's earlier step that is %s does not count",
		(_, statuses) => {
			const claim = sequenceClaim();
			claim.facts.history.push(
				step("day_2", 200),
				step("day_5", 120),
				...statuses.map((s) => step("day_7", 60, s)),
			);
			expectSent(claim);
		},
	);

	it.each(["dead", "failed"])(
		"the alert's earlier attempt that is %s does not count",
		(status) => {
			const claim = alertClaim("attempt_4");
			claim.facts.history.push(attempt(1), attempt(2), attempt(3, status));
			expectSent(claim);
		},
	);

	it.each(["dead", "failed"])(
		"missed_call: another occurrence of the same subject that is %s does not block this one",
		(status) => {
			const claim = claimFor("missed_call");
			claim.facts.history.push(
				rowOf("missed_call", "earlier", addMs(NOW, -hours(2)), status),
			);
			expectSent(claim);
		},
	);

	/* Kills H3 and H4: what was transmitted, or may yet be, still counts. */
	it.each([
		["sent, with a dead later row", ["sent", "dead"]],
		["dead, with a sent row", ["dead", "sent"]],
		["queued", ["queued"]],
		["failed, and queued again", ["failed", "queued"]],
	] as const)(
		"a sequence's earlier step that is %s still counts",
		(_, statuses) => {
			const claim = sequenceClaim();
			claim.facts.history.push(
				step("day_2", 200),
				step("day_5", 120),
				...statuses.map((s) => step("day_7", 60, s)),
			);
			expectSkip(claim, "max_sends_reached");
		},
	);

	it.each(["dead", "sent", "skipped"])(
		"the claimed row's own %s row is still already_sent (C5)",
		(status) => {
			const claim = claimFor("missed_call");
			claim.facts.history = [
				ownHistoryRow(claim),
				ownHistoryRow(claim, status),
			];
			expectSkip(claim, "already_sent");
		},
	);

	it("a history row that is not a well-formed record is still handed on, and refused", () => {
		const claim = claimFor("missed_call");
		claim.facts.history.push(
			{ ...step("day_2", 1), status: "transmitted" },
			"not a row",
		);
		const result = plan(claim);
		expect(sendsOf(result)).toEqual([]);
		expect(dispositions(result)).toEqual([
			{ kind: "skip", reason: "invalid_input" },
		]);
		expect(at(claim.facts.candidate, "subject").id).toBe(SUBJECT_ID);
	});
});
