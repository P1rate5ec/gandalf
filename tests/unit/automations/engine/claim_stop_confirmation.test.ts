import { describe, expect, it } from "vitest";
import { planClaim } from "../../../../src/domain/automations/engine/claim.js";
import {
	type ClaimRunResult,
	STOP_CONFIRMATION_TRIGGER_ID,
	UNUSABLE_DATA_SKIP_REASONS,
} from "../../../../src/domain/automations/engine/claim_contract.js";
import { runClaim } from "../../../../src/domain/automations/engine/claim_run.js";
import { triggerInfo } from "../../../../src/domain/automations/engine/switches.js";
import {
	atInstant,
	type ClaimObj,
	ClaimWorld,
	dispositions,
	MAX_ATTEMPTS,
	NIGHT,
	ownerTasksOf,
	ownHistoryRow,
	PHONE_A,
	PHONE_B,
	PHONE_C,
	planOf,
	refSha,
	sendsOf,
} from "../../../support/claim_world.js";
import {
	addMs,
	BUSINESS_NAME,
	CONTACT_ID,
	event,
	expectedKey,
	historyRecord,
	hours,
	type Json,
	minutes,
	NOW,
	type Obj,
	OTHER_CONTACT_ID,
	QUIET,
	TZ,
} from "./fixtures.js";

/*
 * E-26, second half (with E-14): "one confirmation is sent for a STOP".
 *
 * FOR BOBBY AND COUNSEL TO CHECK: whether a STOP confirmation may ignore quiet hours (and
 * the daily cap, and the missing consent) is theirs to decide, not this unit's. This file
 * pins the reading below, which the coordinator confirmed as reading 14; it is kept apart
 * from the other claim tests so that it can be dropped or rewritten alone if they rule
 * otherwise.
 *
 * THE WHOLE OF THIS FILE IS A RULING (contract C11), confirmed by the coordinator. The
 * spec says a STOP "gets one confirmation" and nothing more; the confirmation is not one
 * of the registry's triggers, so decide() refuses it as an unknown trigger, and it must
 * go to a number that has just opted out, which decide() would refuse too. The reading
 * chosen, the narrowest that still sends it:
 *
 *   a queue row whose trigger_id is STOP_CONFIRMATION_TRIGGER_ID ("keyword_answer", the
 *   id caps.ts already exempts from the cross-function cap) is not put to decide(). Its
 *   candidate's subject.id names the inbound STOP event it answers. It is sent when, and
 *   only when:
 *     - rules C1, C6 and C7 hold as for any row (normalised, the row is the candidate's,
 *       below its retry limit);
 *     - among the events (scoped as in C3) exactly that event is found, it is a definite
 *       STOP (kind stop_keyword, or inbound words classifyInbound reads as "stop"; never
 *       an uncertain one, never the owner's console opt-out) and it came from the
 *       candidate's address; otherwise `stop_not_found`;
 *     - no history row with the row's key exists outside the in-flight states
 *       (`already_sent`): one confirmation per STOP, however often the row is claimed;
 *     - the template is approved (`template_not_approved`), the business name is set
 *       (`business_name_not_set`, E-16), the contact is not erased (`contact_erased`) and
 *       the address has not bounced (`address_unusable`).
 *   It is NOT held by the opt-out it confirms, by consent, switches, caps or quiet hours.
 *   It raises no owner task when skipped. ClaimPlan.decision is null for it.
 *
 * If the coordinator rules the confirmation out of this unit, this file is dropped whole;
 * no other test file depends on it.
 */

const STOP_ID = "stop-event-1";
const STOP_AT = addMs(NOW, -minutes(1));

function confirmation(): ClaimObj {
	const key = expectedKey({
		trigger_id: STOP_CONFIRMATION_TRIGGER_ID,
		contact_id: CONTACT_ID,
		subject_id: STOP_ID,
		occurrence: "stop_confirmation",
	});
	const claim: ClaimObj = {
		now: NOW,
		row: {
			id: "row-1",
			trigger_id: STOP_CONFIRMATION_TRIGGER_ID,
			idempotency_key: key,
			contact_id: CONTACT_ID,
			address: PHONE_A,
			due_at: STOP_AT,
			attempts: 0,
			/* Ruling 5 of review round 2 (C7): a claimed row has been leased once. */
			claims: 1,
		},
		facts: {
			candidate: {
				contact: {
					id: CONTACT_ID,
					address: PHONE_A,
					channel: "sms",
					timezone: TZ,
					erased_at: null,
				},
				subject: {
					entity: "inbound message",
					id: STOP_ID,
					contact_id: CONTACT_ID,
				},
				occurrence: "stop_confirmation",
				started_at: STOP_AT,
				due_at: STOP_AT,
				latest_at: null,
				message: {
					template_id: "tpl_stop_confirmation",
					template_approved: true,
					required_facts: [],
					facts: {},
				},
				offer_policy: null,
				run_approval: null,
			},
			contact_addresses: [
				{ address: PHONE_A, channel: "sms" },
				{ address: PHONE_B, channel: "sms" },
			],
			events: [
				event("inbound_message", STOP_AT, {
					id: STOP_ID,
					address: PHONE_A,
					text: "STOP",
				}),
			],
			history: [],
			consents: [],
			approval: null,
			business: {
				name: BUSINESS_NAME,
				timezone: TZ,
				quiet_hours: { ...QUIET },
				owner_alert_addresses: [],
				/* Ruling 3 of review round 2 (C11): the one template configured for it. */
				stop_confirmation_template_id: "tpl_stop_confirmation",
			},
			settings: null,
			switches: {},
		},
		retry: { max_attempts: MAX_ATTEMPTS },
	};
	claim.facts.history.push(ownHistoryRow(claim));
	return claim;
}

const plan = (claim: ClaimObj) => planOf(planClaim, claim);

function expectNoSend(claim: ClaimObj, reasons: readonly string[]): void {
	const result = plan(claim);
	expect(sendsOf(result)).toEqual([]);
	const only = dispositions(result);
	expect(only).toHaveLength(1);
	expect(only[0]?.kind).toBe("skip");
	const reason = (only[0] as { reason: string }).reason;
	expect(reasons).toContain(reason);
	/*
	 * Re-frozen (review round 3, ruling 8, CLM-22): this was toEqual([]) for every case. A
	 * refusal of unusable data (address_not_normalisable, channel_unknown, invalid_input)
	 * now raises the one task claim_refused; refusals on the merits stay silent.
	 */
	expect(ownerTasksOf(result).map((t) => t.reason)).toEqual(
		(UNUSABLE_DATA_SKIP_REASONS as readonly string[]).includes(reason)
			? ["claim_refused"]
			: [],
	);
}

describe("E-26: one confirmation is sent for a STOP", () => {
	it("the confirmation is not a registry trigger, so the engine's decide() is not asked", () => {
		expect(STOP_CONFIRMATION_TRIGGER_ID).toBe("keyword_answer");
		expect(triggerInfo(STOP_CONFIRMATION_TRIGGER_ID)).toBeUndefined();
	});

	it("a STOP from the candidate's number gets its confirmation, to that number, exactly the payload hashed", () => {
		const claim = confirmation();
		const result = plan(claim);
		const payload = {
			message: claim.facts.candidate.message as Json,
			to: { address: PHONE_A, channel: "sms" },
			sender: BUSINESS_NAME,
			template_version: null,
		};
		expect(result.effects).toEqual([
			{
				kind: "send",
				payload,
				payload_hash: refSha(payload),
				idempotency_key: claim.row.idempotency_key,
				approval_id: null,
				on_failure: null,
			},
		]);
		expect(result.decision).toBeNull();
	});

	it("it is not held by the opt-out it confirms, nor by consent, switches, caps or quiet hours", () => {
		const claim = atInstant(confirmation(), NIGHT);
		const stop = claim.facts.events[0] as Obj;
		stop.at = addMs(NIGHT, -minutes(1));
		claim.facts.events.push(
			event("stop_keyword", addMs(NIGHT, -minutes(1)), { address: PHONE_A }),
			event("opt_out", addMs(NIGHT, -hours(50)), { contact_id: CONTACT_ID }),
			event("inbound_message", addMs(NIGHT, -hours(40)), {
				id: "older",
				address: PHONE_B,
				text: "can you stop by Friday?",
			}),
		);
		claim.facts.history.push(
			historyRecord({
				idempotency_key: "fu1:00000000000000f1",
				trigger_id: "missed_call",
				contact_id: CONTACT_ID,
				address: PHONE_A,
				at: addMs(NIGHT, -hours(1)),
				status: "sent",
			}),
		);
		expect(sendsOf(plan(claim))).toHaveLength(1);
	});

	it.each(["stop_keyword", "inbound_message", "reply"])(
		"a definite STOP recorded as %s is confirmed",
		(kind) => {
			const claim = confirmation();
			claim.facts.events = [
				event(kind, STOP_AT, {
					id: STOP_ID,
					address: PHONE_A,
					...(kind === "stop_keyword" ? {} : { text: " stop. " }),
				}),
			];
			expect(sendsOf(plan(claim))).toHaveLength(1);
		},
	);

	/* Ruling 6 of review round 2 (C5 amended): a `cancelled` own-key row no longer blocks. */
	it.each(["sent", "dead", "skipped"])(
		"exactly one: a row with its key already %s is not confirmed again",
		(status) => {
			const claim = confirmation();
			claim.facts.history = [ownHistoryRow(claim, status)];
			expectNoSend(claim, ["already_sent"]);
		},
	);

	it("exactly one through the ports: claimed twice, and re-claimed after a crash, it is delivered once", async () => {
		const claim = confirmation();
		const world = new ClaimWorld(claim);
		const options = { max_attempts: MAX_ATTEMPTS };
		world.queue.failNext("markSent");
		const held = world.claim();
		await runClaim(held, world.ports, options).catch(() => undefined);
		world.queue.expireLeases();
		const second: ClaimRunResult = await runClaim(
			world.claim(),
			world.ports,
			options,
		);
		expect(second.status).toBe("sent");
		const late = await runClaim(held, world.ports, options);
		expect(late.status).toBe("skipped");
		expect(world.sender.delivered.size).toBe(1);
		expect(world.sender.calls).toHaveLength(2);
		expect(world.sender.calls[1]).toEqual(world.sender.calls[0]);
		expect(world.queue.get("row-1").state).toBe("sent");
	});
});

describe("E-26: nothing is confirmed that was not a STOP from that address", () => {
	it.each([
		["there are no events", () => []],
		[
			"the event named is not among them",
			() => [
				event("inbound_message", STOP_AT, {
					id: "another-event",
					address: PHONE_A,
					text: "STOP",
				}),
			],
		],
		[
			"the event named is an ordinary message",
			() => [
				event("inbound_message", STOP_AT, {
					id: STOP_ID,
					address: PHONE_A,
					text: "thanks, see you Friday",
				}),
			],
		],
		[
			"the event named is only an uncertain STOP",
			() => [
				event("inbound_message", STOP_AT, {
					id: STOP_ID,
					address: PHONE_A,
					text: "can you stop by Friday?",
				}),
			],
		],
		[
			"the event named is a HELP",
			() => [
				event("inbound_message", STOP_AT, {
					id: STOP_ID,
					address: PHONE_A,
					text: "HELP",
				}),
			],
		],
		[
			"the STOP came from the contact's other number",
			() => [
				event("inbound_message", STOP_AT, {
					id: STOP_ID,
					address: PHONE_B,
					text: "STOP",
				}),
			],
		],
		[
			"the STOP is another contact's, from another number",
			() => [
				event("inbound_message", STOP_AT, {
					id: STOP_ID,
					address: PHONE_C,
					contact_id: OTHER_CONTACT_ID,
					text: "STOP",
				}),
			],
		],
		[
			"the event named is the owner's console opt-out, not the person's words",
			() => [
				event("owner_console_opt_out", STOP_AT, {
					id: STOP_ID,
					address: PHONE_A,
				}),
			],
		],
		[
			"the STOP carries no address",
			() => [event("inbound_message", STOP_AT, { id: STOP_ID, text: "STOP" })],
		],
	] as const)("no confirmation when %s", (_, events) => {
		const claim = confirmation();
		claim.facts.events = events();
		expectNoSend(claim, ["stop_not_found"]);
	});

	it.each([
		[
			"the template is not approved",
			["template_not_approved"],
			(c: ClaimObj) => {
				(c.facts.candidate.message as Obj).template_approved = false;
			},
		],
		[
			"the business name is not set",
			["business_name_not_set"],
			(c: ClaimObj) => {
				c.facts.business.name = "  ";
			},
		],
		[
			"the contact is erased",
			["contact_erased"],
			(c: ClaimObj) => {
				(c.facts.candidate.contact as Obj).erased_at = NOW;
			},
		],
		[
			"the number has bounced",
			["address_unusable"],
			(c: ClaimObj) => {
				c.facts.events.push(
					event("invalid_number_or_bounce", STOP_AT, { address: PHONE_A }),
				);
			},
		],
		[
			"the number cannot be normalised",
			["address_not_normalisable"],
			(c: ClaimObj) => {
				(c.facts.candidate.contact as Obj).address = "202-555-0123";
				c.row.address = "202-555-0123";
			},
		],
		[
			"the channel is unknown",
			["channel_unknown"],
			(c: ClaimObj) => {
				(c.facts.candidate.contact as Obj).channel = "whatsapp";
			},
		],
		[
			"the row's address is not the candidate's",
			["address_changed"],
			(c: ClaimObj) => {
				c.row.address = PHONE_B;
			},
		],
		[
			"the row is another candidate's",
			["row_mismatch"],
			(c: ClaimObj) => {
				c.row.idempotency_key = "fu1:00000000000000f2";
			},
		],
		[
			"the candidate has no message",
			["invalid_input", "facts_incomplete"],
			(c: ClaimObj) => {
				delete c.facts.candidate.message;
			},
		],
	] as const)("no confirmation when %s", (_, reasons, change) => {
		const claim = confirmation();
		change(claim);
		expectNoSend(claim, reasons);
	});

	/*
	 * Rewritten for ruling 4 of review round 2 (C12): an unreadable list is a fault, not a
	 * skip. It was: skip with a reason among invalid_input, facts_incomplete (and
	 * stop_not_found for the events).
	 */
	it.each(["events", "history"] as const)(
		"no confirmation when the %s cannot be read: the fault facts_incomplete, no task",
		(name) => {
			const claim = confirmation();
			(claim.facts as unknown as Record<string, unknown>)[name] = null;
			const result = plan(claim);
			expect(sendsOf(result)).toEqual([]);
			expect(dispositions(result)).toEqual([
				{ kind: "failed", fault: "facts_incomplete" },
			]);
			expect(ownerTasksOf(result)).toEqual([]);
		},
	);

	it("at its retry limit the confirmation is dead and the owner is told", () => {
		const claim = confirmation();
		claim.row.attempts = MAX_ATTEMPTS;
		const result = plan(claim);
		expect(sendsOf(result)).toEqual([]);
		expect(dispositions(result)).toEqual([
			{ kind: "dead", reason: "retry_limit" },
		]);
		expect(ownerTasksOf(result)).toHaveLength(1);
	});
});
