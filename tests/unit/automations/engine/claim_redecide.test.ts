import { describe, expect, it } from "vitest";
import { planClaim } from "../../../../src/domain/automations/engine/claim.js";
import {
	claimEffectSchema,
	OWN_ROW_IN_FLIGHT_STATUSES,
} from "../../../../src/domain/automations/engine/claim_contract.js";
import { AUTOMATION_FUNCTIONS } from "../../../../src/domain/automations/index.js";
import {
	approvalOf,
	type ClaimObj,
	claimFor,
	dispositions,
	EMAIL_A,
	EMAIL_OTHER,
	isOwnerAlertTrigger,
	MAX_ATTEMPTS,
	needsPerSend,
	OWNER_PHONE,
	onFailureOf,
	ownerTasksOf,
	ownHistoryRow,
	PHONE_A,
	PHONE_B,
	PLAN_DEPS,
	planOf,
	referenceDecision,
	refPayload,
	refSha,
	sendsOf,
} from "../../../support/claim_world.js";
import {
	addMs,
	at,
	CONTACT_ID,
	consentRecord,
	deepFreeze,
	event,
	expectedKey,
	historyRecord,
	hours,
	isOutbound,
	minutes,
	NOW,
	type Obj,
	OTHER_CONTACT_ID,
	OTHER_SUBJECT_ID,
	SUBJECT_ID,
	triggerEntries,
} from "./fixtures.js";

/*
 * E-21: the queue decides again at claim time (and at not_before: claim_run.test.ts),
 * with fresh events, consents and history, and leaves the candidate's own queue row and
 * its own approval row OUT of history; otherwise every claim is `already_sent` or counts
 * against its own cap.
 *
 * Rulings (contract C5, C6, C7, C10), for the coordinator to confirm:
 *   - "own rows" are the history rows that carry the claimed row's idempotency key in a
 *     state still in flight: queued, leased, pending_approval, approved. The key is unique
 *     in the database (E-27), so these are the queue row and its approval row and nothing
 *     else. A row with that key in any other state (sent, dead, cancelled, skipped) stays
 *     in history, so a duplicate or late claim of a finished row is `already_sent`;
 *   - the claimed row must agree with the freshly read candidate: the same contact and
 *     the key the fresh candidate gives (row_mismatch), the same normalised address
 *     (address_changed: nothing goes to the old address and nothing to the new one);
 *   - a row whose attempts have reached retry.max_attempts is dead and raises an owner
 *     task; an attempts count or a limit that is not a whole number sends nothing;
 *   - a plan holds exactly one effect that is not an owner task.
 *
 * Wrong implementations these cases must kill:
 *   M1 includes the candidate's own row in history (every claim already_sent);
 *   M2 leaves the own row in for the caps (one message a day is never sent);
 *   M3 leaves out every row with the claimed key, so a finished row is sent again;
 *   M4 leaves out rows by contact or trigger, so the caps count nothing;
 *   M5 decides from what was true at enqueue (a consent since revoked, a switch since
 *      turned off, a reply since received, an address since changed).
 */

const TRIGGER = "estimate_day_2_5_10";
const TIER4 = "referral_after_job";
const OWNER_ALERT = "owner_alert";

const plan = (claim: ClaimObj) => planOf(planClaim, claim);

function expectSkip(claim: ClaimObj, reason: string | readonly string[]): void {
	const result = plan(claim);
	expect(sendsOf(result)).toEqual([]);
	const only = dispositions(result);
	expect(only).toHaveLength(1);
	expect(only[0]?.kind).toBe("skip");
	expect(typeof reason === "string" ? [reason] : reason).toContain(
		(only[0] as { reason?: string }).reason,
	);
}

/** Another send of the same trigger for the same subject (a later step of the sequence). */
function stepRow(occurrence: string, at_: string, status = "sent"): Obj {
	return historyRecord({
		idempotency_key: expectedKey({
			trigger_id: TRIGGER,
			contact_id: CONTACT_ID,
			subject_id: SUBJECT_ID,
			occurrence,
		}),
		trigger_id: TRIGGER,
		contact_id: CONTACT_ID,
		subject_id: SUBJECT_ID,
		address: PHONE_A,
		at: at_,
		status,
	});
}

describe("E-21: the candidate's own rows are left out of history", () => {
	it("the builder's claim holds its own leased row in history, and still sends", () => {
		const claim = claimFor(TRIGGER);
		expect(claim.facts.history).toEqual([ownHistoryRow(claim, "leased")]);
		const result = plan(claim);
		expect(result.effects).toEqual([
			{
				kind: "send",
				payload: refPayload(claim),
				payload_hash: refSha(refPayload(claim)),
				idempotency_key: claim.row.idempotency_key,
				approval_id: null,
				on_failure: null,
			},
		]);
		expect(result.decision).toEqual(referenceDecision(claim));
	});

	/* Kills M1 and M2: the own row carries the candidate's key, contact, subject and
	 * address at this very instant, so left in it is already_sent, and with that check
	 * removed it would still fill per_contact_per_day (1) and the cross-function cap (1). */
	it.each(OWN_ROW_IN_FLIGHT_STATUSES)(
		"its own row in state %s is neither already_sent nor counted against a cap",
		(status) => {
			const claim = claimFor(TRIGGER);
			claim.facts.history = [ownHistoryRow(claim, status)];
			expect(sendsOf(plan(claim))).toHaveLength(1);
			expect(plan(claim).decision).toMatchObject({ outcome: "send" });
		},
	);

	it("its own queue row and its own approval row together are both left out (a tier-4 send)", () => {
		const claim = claimFor(TIER4);
		claim.facts.history = [
			ownHistoryRow(claim, "leased"),
			ownHistoryRow(claim, "approved"),
		];
		claim.facts.approval = approvalOf(claim);
		const sends = sendsOf(plan(claim));
		expect(sends).toHaveLength(1);
		expect(sends[0]?.approval_id).toBe("approval-1");
	});

	/* Kills M3. Superseded in part by ruling 6 of review round 2 (C5 amended): a
	 * `cancelled` own-key row no longer blocks (claim_review_bounds.test.ts pins it). */
	it.each(["sent", "dead", "skipped"])(
		"a row with the claimed key in the finished state %s stays: already_sent",
		(status) => {
			const claim = claimFor(TRIGGER);
			claim.facts.history = [ownHistoryRow(claim, status)];
			expectSkip(claim, "already_sent");
			/* Beside the leased row too: a late second worker reads both. */
			claim.facts.history = [
				ownHistoryRow(claim, "leased"),
				ownHistoryRow(claim, status),
			];
			expectSkip(claim, "already_sent");
		},
	);

	/* Kills M2 and M4: the cap is counted from the OTHER rows, all of them. */
	it("caps are counted without the candidate's own row and with every other row", () => {
		const alone = claimFor(TRIGGER);
		expect(sendsOf(plan(alone))).toHaveLength(1);

		const afterAnother = claimFor(TRIGGER);
		afterAnother.facts.history.push(
			historyRecord({
				idempotency_key: "fu1:00000000000000b1",
				trigger_id: TRIGGER,
				contact_id: CONTACT_ID,
				subject_id: OTHER_SUBJECT_ID,
				address: PHONE_A,
				at: addMs(NOW, -hours(3)),
				status: "sent",
			}),
		);
		expectSkip(afterAnother, "cap_reached");

		const anotherQueued = claimFor(TRIGGER);
		anotherQueued.facts.history.push(
			historyRecord({
				idempotency_key: "fu1:00000000000000b2",
				trigger_id: "missed_call",
				contact_id: CONTACT_ID,
				subject_id: OTHER_SUBJECT_ID,
				address: PHONE_B,
				at: addMs(NOW, -minutes(5)),
				status: "leased",
			}),
		);
		expectSkip(anotherQueued, "cap_reached");

		const someoneElse = claimFor(TRIGGER);
		someoneElse.facts.history.push(
			historyRecord({
				idempotency_key: "fu1:00000000000000b3",
				trigger_id: "missed_call",
				contact_id: OTHER_CONTACT_ID,
				subject_id: OTHER_SUBJECT_ID,
				address: "+12025550177",
				at: addMs(NOW, -hours(3)),
				status: "sent",
			}),
		);
		expect(sendsOf(plan(someoneElse))).toHaveLength(1);
	});

	it("the sequence limit counts the earlier steps and not this one", () => {
		/* estimate_day_2_5_10 sends at most three per lead. Earlier steps lie outside the
		 * rolling day, so only the per-instance limit is in play. */
		const third = claimFor(TRIGGER);
		third.facts.candidate.occurrence = "day_10";
		third.row.idempotency_key = expectedKey({
			trigger_id: TRIGGER,
			contact_id: CONTACT_ID,
			subject_id: SUBJECT_ID,
			occurrence: "day_10",
		});
		third.facts.history = [
			ownHistoryRow(third, "leased"),
			stepRow("day_2", addMs(NOW, -hours(200))),
			stepRow("day_5", addMs(NOW, -hours(120))),
		];
		expect(sendsOf(plan(third))).toHaveLength(1);

		third.facts.history.push(stepRow("day_7", addMs(NOW, -hours(60))));
		expectSkip(third, "max_sends_reached");
	});

	it("an approval is awaited, not sent past, when the tier-4 row has none yet", () => {
		const claim = claimFor(TIER4);
		claim.facts.history = [
			ownHistoryRow(claim, "leased"),
			ownHistoryRow(claim, "pending_approval"),
		];
		const reference = referenceDecision(claim);
		expect(reference.outcome).toBe("needs_approval");
		const result = plan(claim);
		expect(result.effects).toEqual([
			{
				kind: "await_approval",
				idempotency_key: claim.row.idempotency_key,
				payload_hash: reference.payload_hash,
				payload_sha256: refSha(refPayload(claim)),
			},
		]);
	});
});

describe("E-21: decided again from what is true at the claim (M5)", () => {
	it("consent revoked between enqueue and claim: nothing is sent", () => {
		const revoked = claimFor(TRIGGER);
		for (const record of revoked.facts.consents as Obj[])
			record.revoked_at = addMs(NOW, -minutes(30));
		expectSkip(revoked, "no_consent");

		const gone = claimFor(TRIGGER);
		gone.facts.consents = [];
		expectSkip(gone, "no_consent");

		const declined = claimFor(TRIGGER);
		declined.facts.consents.push(
			consentRecord({
				id: "consent-declined",
				address: PHONE_A,
				status: "declined",
				recorded_at: addMs(NOW, -minutes(30)),
			}),
		);
		expectSkip(declined, "no_consent");

		const otherAddress = claimFor(TRIGGER);
		for (const record of otherAddress.facts.consents as Obj[])
			record.address = PHONE_B;
		expectSkip(otherAddress, "no_consent");
	});

	it("the switch turned off between enqueue and claim: nothing is sent", () => {
		const claim = claimFor(TRIGGER);
		claim.facts.switches = {};
		expectSkip(claim, "switch_off");
	});

	it("a reply, a STOP or an erasure that arrived between enqueue and claim stops it", () => {
		const reply = claimFor(TRIGGER);
		reply.facts.events.push(
			event("reply", addMs(NOW, -minutes(10)), { address: PHONE_A }),
		);
		expectSkip(reply, "stopped");

		const stop = claimFor(TRIGGER);
		stop.facts.events.push(
			event("inbound_message", addMs(NOW, -minutes(1)), {
				address: PHONE_A,
				text: "STOP",
			}),
		);
		expectSkip(stop, "opted_out");

		const erased = claimFor(TRIGGER);
		at(erased.facts.candidate, "contact").erased_at = addMs(NOW, -minutes(1));
		expectSkip(erased, "contact_erased");
	});

	it("the template's approval withdrawn, or the business name unset, since enqueue: nothing is sent", () => {
		const template = claimFor(TRIGGER);
		at(template.facts.candidate, "message").template_approved = false;
		expectSkip(template, "template_not_approved");
		const name = claimFor(TRIGGER);
		name.facts.business.name = null;
		expectSkip(name, "business_name_not_set");
	});

	/* Kills: sends to the row's stored address (the old one), or silently to the new one
	 * for which the row was never queued. */
	it("the address changed between enqueue and claim: nothing goes to the old address or the new", () => {
		const phone = claimFor(TRIGGER);
		at(phone.facts.candidate, "contact").address = PHONE_B;
		for (const record of phone.facts.consents as Obj[])
			record.address = PHONE_B;
		/* The engine alone would send to the new number: only the row's address refuses. */
		expect(referenceDecision(phone).outcome).toBe("send");
		expectSkip(phone, "address_changed");

		const email = claimFor("review_after_completion", { channel: "email" });
		at(email.facts.candidate, "contact").address = EMAIL_OTHER;
		for (const record of email.facts.consents as Obj[])
			record.address = EMAIL_OTHER;
		expect(email.row.address).toBe(EMAIL_A);
		expectSkip(email, "address_changed");

		const channel = claimFor("review_after_completion");
		at(channel.facts.candidate, "contact").channel = "email";
		at(channel.facts.candidate, "contact").address = EMAIL_A;
		for (const record of channel.facts.consents as Obj[]) {
			record.address = EMAIL_A;
			record.channel = "email";
		}
		expect(channel.row.address).toBe(PHONE_A);
		/* The row's number is no address at all on the new channel: either reading refuses. */
		expectSkip(channel, ["address_changed", "row_invalid"]);
	});

	it("a row that is not this candidate's is refused: another contact, another key", () => {
		const contact = claimFor(TRIGGER);
		contact.row.contact_id = OTHER_CONTACT_ID;
		expectSkip(contact, "row_mismatch");

		const occurrence = claimFor(TRIGGER);
		occurrence.facts.candidate.occurrence = "second";
		expect(referenceDecision(occurrence).outcome).toBe("send");
		expectSkip(occurrence, "row_mismatch");

		const subject = claimFor(TRIGGER);
		at(subject.facts.candidate, "subject").id = OTHER_SUBJECT_ID;
		expectSkip(subject, "row_mismatch");

		const key = claimFor(TRIGGER);
		key.row.idempotency_key = "fu1:ffffffffffffffff";
		expectSkip(key, "row_mismatch");
	});

	it("the trigger decided is the row's: an unknown one or an inbound one sends nothing", () => {
		const unknown = claimFor(TRIGGER);
		unknown.row.trigger_id = "not_a_trigger";
		expectSkip(unknown, ["unknown_trigger", "row_mismatch", "row_invalid"]);
		const prototype = claimFor(TRIGGER);
		prototype.row.trigger_id = "constructor";
		expectSkip(prototype, ["unknown_trigger", "row_mismatch", "row_invalid"]);
	});
});

describe("E-20, E-21: the retry limit and a malformed row", () => {
	it("a row below its retry limit is decided; at or past it the row is dead and an owner task is raised", () => {
		for (let attempts = 0; attempts < MAX_ATTEMPTS; attempts++) {
			const claim = claimFor(TRIGGER);
			claim.row.attempts = attempts;
			expect(sendsOf(plan(claim))).toHaveLength(1);
		}
		for (const attempts of [MAX_ATTEMPTS, MAX_ATTEMPTS + 1, 1000]) {
			const claim = claimFor(TRIGGER);
			claim.row.attempts = attempts;
			const result = plan(claim);
			expect(sendsOf(result)).toEqual([]);
			expect(dispositions(result)).toEqual([
				{ kind: "dead", reason: "retry_limit" },
			]);
			const tasks = ownerTasksOf(result);
			expect(tasks).toHaveLength(1);
			expect(tasks[0]).toMatchObject({
				reason: "dead_letter",
				detail: "retry_limit",
				trigger_id: TRIGGER,
				contact_id: CONTACT_ID,
				subject_id: SUBJECT_ID,
			});
		}
	});

	it.each([
		-1,
		1.5,
		Number.NaN,
		Number.POSITIVE_INFINITY,
		"0",
		null,
		undefined,
		{},
	])("an attempts count of %j sends nothing", (attempts) => {
		const claim = claimFor(TRIGGER) as unknown as {
			row: Record<string, unknown>;
		};
		claim.row.attempts = attempts;
		const result = planClaim(claim, PLAN_DEPS);
		expect(sendsOf(result)).toEqual([]);
		expect(dispositions(result)).toHaveLength(1);
	});

	it.each([
		0,
		-3,
		2.5,
		Number.NaN,
		Number.POSITIVE_INFINITY,
		"3",
		null,
		undefined,
	])("a retry limit of %j sends nothing", (limit) => {
		const claim = claimFor(TRIGGER) as unknown as {
			retry: Record<string, unknown>;
		};
		claim.retry.max_attempts = limit;
		const result = planClaim(claim, PLAN_DEPS);
		expect(sendsOf(result)).toEqual([]);
		expect(dispositions(result)).toHaveLength(1);
	});

	it.each(["id", "trigger_id", "idempotency_key", "contact_id", "address"])(
		"a row without a readable %s sends nothing",
		(name) => {
			for (const bad of [undefined, null, "", 7, {}]) {
				const claim = claimFor(TRIGGER) as unknown as {
					row: Record<string, unknown>;
				};
				claim.row[name] = bad;
				const result = planClaim(claim, PLAN_DEPS);
				expect(sendsOf(result)).toEqual([]);
				expect(dispositions(result)).toHaveLength(1);
				expect(dispositions(result)[0]?.kind).toBe("skip");
			}
		},
	);
});

describe("duplicate claims", () => {
	it("planning is pure: the same claim gives the same plan, and the input is not changed", () => {
		for (const trigger of [TRIGGER, TIER4, OWNER_ALERT]) {
			const claim = deepFreeze(claimFor(trigger));
			const before = JSON.stringify(claim);
			const first = planClaim(claim, PLAN_DEPS);
			const second = planClaim(claim, PLAN_DEPS);
			expect(second).toEqual(first);
			expect(JSON.stringify(claim)).toBe(before);
		}
	});

	it("two workers holding the same leased row plan the same send under the same key", () => {
		const a = plan(claimFor(TRIGGER));
		const b = plan(claimFor(TRIGGER));
		expect(sendsOf(a)[0]?.idempotency_key).toBe(sendsOf(b)[0]?.idempotency_key);
		expect(sendsOf(a)[0]?.payload_hash).toBe(sendsOf(b)[0]?.payload_hash);
	});

	it("once the first has marked the row sent, the second worker's claim is already_sent", () => {
		const late = claimFor(TRIGGER);
		late.facts.history = [ownHistoryRow(late, "sent")];
		expectSkip(late, "already_sent");
	});
});

/*
 * Every function of the registry, by iterating the registry itself: a 31st function added
 * later is exercised here, and fails loudly if its happy candidate does not send.
 */
describe("every function and trigger of the registry, claimed", () => {
	const ENTRIES = triggerEntries();
	const label = (e: (typeof ENTRIES)[number]) =>
		`function ${e.fn.number} ${e.trigger.id}`;

	it("the table covers every function, and every class of trigger at least once", () => {
		expect(new Set(ENTRIES.map((e) => e.fn.number)).size).toBe(
			AUTOMATION_FUNCTIONS.length,
		);
		const outbound = ENTRIES.filter((e) => isOutbound(e.trigger));
		expect(outbound.some((e) => isOwnerAlertTrigger(e.trigger.id))).toBe(true);
		expect(outbound.some((e) => needsPerSend(e.trigger.id))).toBe(true);
		expect(outbound.some((e) => e.trigger.owner_approval === "each_run")).toBe(
			true,
		);
		expect(
			outbound.some(
				(e) =>
					e.trigger.caps.quiet_hours === "recipient_local_except_direct_reply",
			),
		).toBe(true);
		expect(ENTRIES.some((e) => !isOutbound(e.trigger))).toBe(true);
		for (const basis of [
			"transactional_reply",
			"service_message",
			"marketing",
			"owner_internal",
		])
			expect(outbound.some((e) => e.fn.consent.basis === basis)).toBe(true);
	});

	it.each(
		ENTRIES.filter((e) => !isOutbound(e.trigger)).map((e) => ({
			name: label(e),
			e,
		})),
	)(
		"$name is the call's own tool: a claimed row for it sends nothing",
		({ e }) => {
			const claim = claimFor(e.trigger.id, { switchKey: e.fn.switch.key });
			const result = plan(claim);
			expect(sendsOf(result)).toEqual([]);
			expect(dispositions(result)).toEqual([
				{ kind: "skip", reason: "not_outbound" },
			]);
		},
	);

	it.each(
		ENTRIES.filter((e) => isOutbound(e.trigger)).map((e) => ({
			name: label(e),
			e,
		})),
	)(
		"$name: sends on its own switch, exactly the payload hashed; a STOP since enqueue stops it",
		({ e }) => {
			const id = e.trigger.id;
			const owner = isOwnerAlertTrigger(id);
			const claim = claimFor(id, { switchKey: e.fn.switch.key });

			if (needsPerSend(id)) {
				const waiting = plan(claim);
				expect(sendsOf(waiting)).toEqual([]);
				expect(dispositions(waiting)).toHaveLength(1);
				expect(dispositions(waiting)[0]).toMatchObject({
					kind: "await_approval",
					idempotency_key: claim.row.idempotency_key,
					payload_sha256: refSha(refPayload(claim)),
				});
				claim.facts.approval = approvalOf(claim);
			}
			const result = plan(claim);
			expect(result.effects).toEqual([
				{
					kind: "send",
					payload: refPayload(claim),
					payload_hash: refSha(refPayload(claim)),
					idempotency_key: claim.row.idempotency_key,
					approval_id: needsPerSend(id) ? "approval-1" : null,
					on_failure: onFailureOf(claim),
				},
			]);
			expect(result.decision).toEqual(referenceDecision(claim));
			expect(result.decision?.audit.function_number).toBe(e.fn.number);
			for (const effect of result.effects)
				expect(claimEffectSchema.safeParse(effect).success).toBe(true);

			/* Every other switch off, this one off too: nothing. */
			const off = claimFor(id, { switchKey: e.fn.switch.key });
			off.facts.switches = { [e.fn.switch.key]: false };
			expect(sendsOf(plan(off))).toEqual([]);

			/* A STOP that arrived after the row was queued. */
			claim.facts.events.push(
				owner
					? event("owner_console_opt_out", addMs(NOW, -minutes(2)), {
							address: OWNER_PHONE,
						})
					: event("stop_keyword", addMs(NOW, -minutes(2)), {
							address: PHONE_B,
						}),
			);
			const stopped = plan(claim);
			expect(sendsOf(stopped)).toEqual([]);
			expect(dispositions(stopped)).toEqual([
				{ kind: "skip", reason: "opted_out" },
			]);
			expect(ownerTasksOf(stopped).length).toBe(owner ? 1 : 0);
		},
	);

	it.each(
		ENTRIES.filter(
			(e) => isOutbound(e.trigger) && !isOwnerAlertTrigger(e.trigger.id),
		).map((e) => ({ name: label(e), e })),
	)("$name: by email only where the function lists email", ({ e }) => {
		const claim = claimFor(e.trigger.id, {
			switchKey: e.fn.switch.key,
			channel: "email",
		});
		if (needsPerSend(e.trigger.id)) claim.facts.approval = approvalOf(claim);
		const result = plan(claim);
		if (e.fn.channels.includes("email")) {
			expect(sendsOf(result)).toHaveLength(1);
			expect(sendsOf(result)[0]?.payload.to).toEqual({
				address: EMAIL_A,
				channel: "email",
			});
			expect(sendsOf(result)[0]?.payload_hash).toBe(refSha(refPayload(claim)));
		} else {
			expect(sendsOf(result)).toEqual([]);
			expect(dispositions(result)).toEqual([
				{ kind: "skip", reason: "channel_not_allowed" },
			]);
		}
	});
});
