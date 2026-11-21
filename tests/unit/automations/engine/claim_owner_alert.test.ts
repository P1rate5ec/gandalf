import { describe, expect, it } from "vitest";
import { planClaim } from "../../../../src/domain/automations/engine/claim.js";
import {
	claimEffectSchema,
	type OwnerTaskEffect,
} from "../../../../src/domain/automations/engine/claim_contract.js";
import {
	approvalOf,
	atInstant,
	type ClaimObj,
	claimFor,
	dispositions,
	engineInputOf,
	MAX_ATTEMPTS,
	NIGHT,
	needsPerSend,
	OWNER_ALERT,
	OWNER_PHONE,
	ownerTasksOf,
	ownHistoryRow,
	PHONE_A,
	PHONE_B,
	PLAN_DEPS,
	planOf,
	sendsOf,
} from "../../../support/claim_world.js";
import {
	addMs,
	at,
	CONTACT_ID,
	event,
	expectedKey,
	historyRecord,
	hours,
	minutes,
	NOW,
	type Obj,
	OTHER_SUBJECT_ID,
	OWNER_CONTACT_ID,
	outboundTriggerIds,
	run,
	SUBJECT_ID,
} from "./fixtures.js";

/*
 * The emergency alert to the owner (function 10's owner_alert) at claim time.
 *
 * E-22: for the owner alert the queue always passes the full events and history: with
 *       neither, the attempt limit cannot be enforced and a console opt-out cannot be
 *       seen (the engine reads an absent list as empty and sends, marked `unbounded`).
 * E-26: an `opt_out_uncertain` hold, and every skip of the owner alert, raises an owner
 *       task at once (or the urgent-task fallback).
 *
 * Rulings (contract C4, C8), for the coordinator to confirm:
 *   - "full" means unscoped: every event and every history row read is passed on for the
 *     owner alert (the engine picks the owner's own address and this emergency itself,
 *     rulings N3 and A1). E-24's scoping is for customer triggers. An acknowledgement
 *     recorded under the caller's contact, or an attempt sent to the second owner number,
 *     must reach the engine;
 *   - an events or history list that is absent, null or not a list is never passed on
 *     and never replaced by an empty list: it is the fault `facts_incomplete` (ruling 4
 *     of review round 2, contract C12: a `failed` disposition, retried) and the urgent
 *     owner task is raised (the owner is still told, by the task);
 *   - "every skip" is literal: whatever the reason, the planner's own refusals and a
 *     dead letter included, exactly one urgent owner task is in the plan. Tasks for one
 *     emergency carry one dedupe_key, so the port keeps one task however often the
 *     attempts raise it. A deferral and a send raise none;
 *   - an owner task names ids and reason codes only: no address, text or fact value.
 *
 * Wrong implementations these cases must kill:
 *   M1 passes an absent list for the owner alert (the engine sends, unbounded);
 *   M2 turns an absent list into [] (the same send, with the mark hidden);
 *   M3 scopes the owner alert's events or history to the owner contact or address;
 *   M4 raises the owner task only for some skip reasons, or only for engine skips;
 *   M5 raises a task per attempt with no shared dedupe key, or puts the number in it.
 */

const plan = (claim: ClaimObj) => planOf(planClaim, claim);

const FACT = "Burst pipe at 12 Example Street";

function alertClaim(
	occurrence = "attempt_1",
	subjectId = SUBJECT_ID,
): ClaimObj {
	const claim = claimFor(OWNER_ALERT);
	const candidate = claim.facts.candidate;
	candidate.occurrence = occurrence;
	at(candidate, "subject").id = subjectId;
	at(candidate, "message").required_facts = ["what_happened"];
	at(candidate, "message").facts = { what_happened: FACT };
	claim.row.idempotency_key = expectedKey({
		trigger_id: OWNER_ALERT,
		contact_id: OWNER_CONTACT_ID,
		subject_id: subjectId,
		occurrence,
	});
	claim.facts.history = [ownHistoryRow(claim)];
	return claim;
}

function attemptRow(n: number, overrides: Obj = {}): Obj {
	return historyRecord({
		idempotency_key: expectedKey({
			trigger_id: OWNER_ALERT,
			contact_id: OWNER_CONTACT_ID,
			subject_id: SUBJECT_ID,
			occurrence: `earlier_${n}`,
		}),
		trigger_id: OWNER_ALERT,
		contact_id: OWNER_CONTACT_ID,
		subject_id: SUBJECT_ID,
		address: OWNER_PHONE,
		at: addMs(NOW, -minutes(5 * (n + 1))),
		status: "sent",
		...overrides,
	});
}

/** No send, the one skip, and exactly one urgent owner task naming it. */
function expectSkippedWithTask(
	claim: unknown,
	reason: string | readonly string[],
): OwnerTaskEffect {
	const result = planClaim(structuredClone(claim), PLAN_DEPS);
	expect(sendsOf(result)).toEqual([]);
	const only = dispositions(result);
	expect(only).toHaveLength(1);
	expect(only[0]?.kind).toBe("skip");
	const given = (only[0] as { reason: string }).reason;
	expect(typeof reason === "string" ? [reason] : reason).toContain(given);
	const tasks = ownerTasksOf(result);
	expect(tasks).toHaveLength(1);
	const task = tasks[0] as OwnerTaskEffect;
	expect(task).toMatchObject({
		kind: "owner_task",
		urgency: "urgent",
		reason: "owner_alert_skipped",
		detail: given,
		trigger_id: OWNER_ALERT,
	});
	expect(task.dedupe_key.length).toBeGreaterThan(0);
	for (const effect of result.effects)
		expect(claimEffectSchema.safeParse(effect).success).toBe(true);
	const text = JSON.stringify(tasks);
	for (const secret of [OWNER_PHONE, PHONE_A, FACT, "+1202"])
		expect(text).not.toContain(secret);
	return task;
}

describe("E-22: the owner alert is decided on the full events and history", () => {
	it("with both lists read, the alert goes and is not marked unbounded", () => {
		const claim = alertClaim();
		const result = plan(claim);
		expect(sendsOf(result)).toHaveLength(1);
		expect(sendsOf(result)[0]?.payload.to).toEqual({
			address: OWNER_PHONE,
			channel: "sms",
		});
		expect(ownerTasksOf(result)).toEqual([]);
		expect(result.decision).toMatchObject({
			outcome: "send",
			audit: { unbounded: false, trigger_id: OWNER_ALERT, function_number: 10 },
		});
	});

	/* Kills M1 and M2. The engine, handed an absent list, sends: that is why the planner
	 * must never hand it one. */
	it.each(["events", "history"] as const)(
		"an absent, null or unreadable %s list is never passed on: no send, the urgent task instead",
		(name) => {
			const engine = engineInputOf(alertClaim()) as Record<string, unknown>;
			delete engine[name];
			expect(run(engine)).toMatchObject({
				outcome: "send",
				audit: { unbounded: true },
			});

			/*
			 * Rewritten for ruling 4 of review round 2 (C12): this was a skip
			 * (facts_incomplete, or invalid_input for the junk values) with the task
			 * owner_alert_skipped. It is now the fault facts_incomplete, retried, and the
			 * urgent task owner_alert_failed with the fault code.
			 */
			const absent = alertClaim() as unknown as {
				facts: Record<string, unknown>;
			};
			delete absent.facts[name];
			const claims: unknown[] = [absent];
			for (const bad of [null, undefined, "none", 0, {}, { length: 0 }]) {
				const claim = alertClaim() as unknown as {
					facts: Record<string, unknown>;
				};
				claim.facts[name] = bad;
				claims.push(claim);
			}
			for (const claim of claims) {
				const result = planClaim(structuredClone(claim), PLAN_DEPS);
				expect(sendsOf(result)).toEqual([]);
				expect(dispositions(result)).toEqual([
					{ kind: "failed", fault: "facts_incomplete" },
				]);
				const tasks = ownerTasksOf(result);
				expect(tasks).toHaveLength(1);
				expect(tasks[0]).toMatchObject({
					urgency: "urgent",
					reason: "owner_alert_failed",
					detail: "facts_incomplete",
					trigger_id: OWNER_ALERT,
				});
				for (const effect of result.effects)
					expect(claimEffectSchema.safeParse(effect).success).toBe(true);
				expect(JSON.stringify(tasks)).not.toContain(OWNER_PHONE);
			}
		},
	);

	/* Kills M3 (history scoped to the owner's contact or address). */
	it("the attempt limit counts every earlier attempt for this emergency, whoever it went to", () => {
		const two = alertClaim("attempt_3");
		two.facts.history.push(
			attemptRow(1),
			attemptRow(2, { contact_id: "owner-second", address: PHONE_B }),
		);
		expect(sendsOf(plan(two))).toHaveLength(1);

		const three = alertClaim("attempt_4");
		three.facts.history.push(
			attemptRow(1),
			attemptRow(2, { contact_id: "owner-second", address: PHONE_B }),
			attemptRow(3, { status: "queued" }),
		);
		expectSkippedWithTask(three, "attempt_limit_reached");

		/* Attempts for another emergency do not count. */
		const other = alertClaim("attempt_1");
		other.facts.history.push(
			attemptRow(1, { subject_id: OTHER_SUBJECT_ID }),
			attemptRow(2, { subject_id: OTHER_SUBJECT_ID }),
			attemptRow(3, { subject_id: OTHER_SUBJECT_ID }),
		);
		expect(sendsOf(plan(other))).toHaveLength(1);
	});

	it("the owner's console opt-out for the alert number is seen", () => {
		for (const extra of [
			{},
			{ contact_id: OWNER_CONTACT_ID },
			{ contact_id: CONTACT_ID },
		]) {
			const claim = alertClaim();
			claim.facts.events.push(
				event("owner_console_opt_out", addMs(NOW, -hours(5)), {
					address: OWNER_PHONE,
					...extra,
				}),
			);
			expectSkippedWithTask(claim, "opted_out");
		}
	});

	/* Kills M3 (events scoped to the owner's contact or address). */
	it("an acknowledgement of this emergency stops the retries, whoever's record carries it", () => {
		for (const extra of [
			{ contact_id: CONTACT_ID, address: PHONE_A },
			{ contact_id: OWNER_CONTACT_ID, address: OWNER_PHONE },
			{},
		]) {
			const claim = alertClaim("attempt_2");
			claim.facts.events.push(
				event("owner_acknowledged", addMs(NOW, -minutes(3)), {
					subject_id: SUBJECT_ID,
					...extra,
				}),
			);
			expectSkippedWithTask(claim, "stopped");
		}
		const otherEmergency = alertClaim("attempt_2");
		otherEmergency.facts.events.push(
			event("owner_acknowledged", addMs(NOW, -minutes(3)), {
				subject_id: OTHER_SUBJECT_ID,
				contact_id: CONTACT_ID,
				address: PHONE_A,
			}),
		);
		expect(sendsOf(plan(otherEmergency))).toHaveLength(1);
	});

	it("customers' STOPs, opt-outs and malformed events do not silence the alert (rulings A4, N3)", () => {
		const claim = alertClaim();
		(claim.facts.events as unknown[]).push(
			event("stop_keyword", addMs(NOW, -hours(2)), { address: PHONE_A }),
			event("opt_out", addMs(NOW, -hours(2)), { contact_id: CONTACT_ID }),
			event("inbound_message", addMs(NOW, -minutes(2)), {
				address: PHONE_A,
				text: "STOP",
			}),
			{ kind: "not_a_kind", at: "whenever", address: PHONE_A },
			{ kind: "reply", at: 5, address: "+1 (202) 555-0123" },
			"not an event",
			null,
		);
		const result = planClaim(claim, PLAN_DEPS);
		expect(sendsOf(result)).toHaveLength(1);
		expect(ownerTasksOf(result)).toEqual([]);
	});

	it("quiet hours, a missing business name and a missing fact never hold the alert", () => {
		const night = atInstant(alertClaim(), NIGHT);
		expect(sendsOf(plan(night))).toHaveLength(1);
		const bare = alertClaim();
		bare.facts.business.name = null;
		at(bare.facts.candidate, "message").facts = {};
		const result = plan(bare);
		expect(sendsOf(result)).toHaveLength(1);
		expect(sendsOf(result)[0]?.payload.sender).toBeNull();
		expect(result.decision?.audit.missing_facts).toEqual(["what_happened"]);
	});
});

interface SkipCase {
	name: string;
	reason: string | readonly string[];
	change: (claim: ClaimObj) => void;
	/** The subject the task names; null where the candidate cannot be read. */
	subject?: string | null;
}

const SKIPS: SkipCase[] = [
	{
		name: "its switch is off",
		reason: "switch_off",
		change: (c) => {
			c.facts.switches = {};
		},
	},
	{
		name: "the number is not on the owner's list",
		reason: "not_owner_address",
		change: (c) => {
			c.facts.business.owner_alert_addresses = [];
		},
	},
	{
		name: "no list of owner numbers is configured",
		reason: "not_owner_address",
		change: (c) => {
			delete c.facts.business.owner_alert_addresses;
		},
	},
	{
		name: "the template is not approved",
		reason: "template_not_approved",
		change: (c) => {
			at(c.facts.candidate, "message").template_approved = false;
		},
	},
	{
		name: "the owner opted the number out in the console",
		reason: "opted_out",
		change: (c) => {
			c.facts.events.push(
				event("owner_console_opt_out", addMs(NOW, -hours(1)), {
					address: OWNER_PHONE,
				}),
			);
		},
	},
	{
		name: "the owner acknowledged this emergency",
		reason: "stopped",
		change: (c) => {
			c.facts.events.push(
				event("owner_acknowledged", addMs(NOW, -minutes(1)), {
					subject_id: SUBJECT_ID,
				}),
			);
		},
	},
	{
		name: "the sequence is finished",
		reason: "stopped",
		change: (c) => {
			c.facts.events.push(
				event("sequence_finished", addMs(NOW, -minutes(1)), {
					subject_id: SUBJECT_ID,
				}),
			);
		},
	},
	{
		name: "the attempt limit is reached",
		reason: "attempt_limit_reached",
		change: (c) => {
			c.facts.history.push(attemptRow(1), attemptRow(2), attemptRow(3));
		},
	},
	{
		name: "this attempt was already sent (a late duplicate claim)",
		reason: "already_sent",
		change: (c) => {
			c.facts.history = [ownHistoryRow(c, "sent")];
		},
	},
	{
		name: "the owner's number bounced",
		reason: "address_unusable",
		change: (c) => {
			c.facts.events.push(
				event("invalid_number_or_bounce", addMs(NOW, -hours(1)), {
					address: OWNER_PHONE,
				}),
			);
		},
	},
	{
		name: "the owner contact is erased",
		reason: "contact_erased",
		change: (c) => {
			at(c.facts.candidate, "contact").erased_at = addMs(NOW, -hours(1));
		},
	},
	{
		name: "the alert is addressed by email (function 10 sends texts)",
		reason: "channel_not_allowed",
		change: (c) => {
			at(c.facts.candidate, "contact").channel = "email";
			at(c.facts.candidate, "contact").address = "owner@example.com";
			c.row.address = "owner@example.com";
		},
	},
	{
		name: "the channel is not one of the closed set",
		reason: ["channel_unknown", "channel_not_allowed"],
		/* Re-frozen (review round 3, ruling 6, CLM-18): refused before C6 binds the candidate, so no subject (was SUBJECT_ID). */
		subject: null,
		change: (c) => {
			at(c.facts.candidate, "contact").channel = "whatsapp";
		},
	},
	{
		name: "the subject is not an urgent call",
		reason: "subject_mismatch",
		change: (c) => {
			at(c.facts.candidate, "subject").entity = "lead";
		},
	},
	{
		name: "the candidate has no message",
		reason: "invalid_input",
		change: (c) => {
			delete c.facts.candidate.message;
		},
	},
	{
		name: "the window for it has passed",
		reason: "window_passed",
		change: (c) => {
			c.facts.candidate.latest_at = addMs(NOW, -minutes(1));
		},
	},
	{
		name: "the owner's number cannot be normalised",
		reason: "address_not_normalisable",
		/* Re-frozen (review round 3, ruling 6, CLM-18): refused before C6 binds the candidate, so no subject (was SUBJECT_ID). */
		subject: null,
		change: (c) => {
			at(c.facts.candidate, "contact").address = "202-555-0100";
			c.row.address = "202-555-0100";
			c.facts.business.owner_alert_addresses = ["202-555-0100"];
		},
	},
	{
		name: "the alert number changed since the row was queued",
		reason: "address_changed",
		change: (c) => {
			at(c.facts.candidate, "contact").address = PHONE_B;
			c.facts.business.owner_alert_addresses = [PHONE_B];
		},
	},
	{
		name: "the row is not this candidate's",
		reason: "row_mismatch",
		/* Re-frozen (review round 3, ruling 6, CLM-18; the review's claim_owner_alert.test.ts:478): row_mismatch names no subject (was SUBJECT_ID). */
		subject: null,
		change: (c) => {
			c.facts.candidate.occurrence = "attempt_9";
		},
	},
	{
		name: "the claim instant cannot be read",
		reason: ["instant_not_normalisable", "invalid_now", "invalid_input"],
		/* Re-frozen (review round 3, ruling 6, CLM-18): refused before C6 binds the candidate, so no subject (was SUBJECT_ID). */
		subject: null,
		change: (c) => {
			c.now = "soon";
		},
	},
	{
		name: "the candidate cannot be read at all",
		reason: [
			"invalid_input",
			"facts_incomplete",
			"row_mismatch",
			"row_invalid",
		],
		subject: null,
		change: (c) => {
			(c.facts as unknown as Record<string, unknown>).candidate = null;
		},
	},
	{
		name: "the business record cannot be read",
		reason: ["invalid_input", "facts_incomplete"],
		change: (c) => {
			(c.facts as unknown as Record<string, unknown>).business = "none";
		},
	},
];

describe("E-26: every skip of the owner alert raises the urgent owner task at once", () => {
	/* Kills M4: one case per reason the alert can be skipped for. */
	it.each(SKIPS)("skipped because $name", ({ reason, change, subject }) => {
		const claim = alertClaim();
		change(claim);
		const task = expectSkippedWithTask(claim, reason);
		expect(task.subject_id).toBe(subject === undefined ? SUBJECT_ID : subject);
	});

	it("a dead letter of the alert raises the urgent task too", () => {
		for (const attempts of [MAX_ATTEMPTS, MAX_ATTEMPTS + 2]) {
			const claim = alertClaim();
			claim.row.attempts = attempts;
			const result = plan(claim);
			expect(sendsOf(result)).toEqual([]);
			expect(dispositions(result)).toEqual([
				{ kind: "dead", reason: "retry_limit" },
			]);
			const tasks = ownerTasksOf(result);
			expect(tasks).toHaveLength(1);
			expect(tasks[0]).toMatchObject({
				urgency: "urgent",
				reason: "owner_alert_failed",
				detail: "retry_limit",
				trigger_id: OWNER_ALERT,
				subject_id: SUBJECT_ID,
			});
		}
	});

	it("a deferral is not a skip: the alert waits for its time and raises nothing", () => {
		const claim = alertClaim("attempt_2");
		claim.facts.candidate.due_at = addMs(NOW, minutes(5));
		const result = plan(claim);
		expect(result.effects).toEqual([
			{
				kind: "reschedule",
				not_before: addMs(NOW, minutes(5)),
				reason: "not_due",
			},
		]);
	});

	/* Kills M5. */
	it("the tasks of one emergency share one dedupe key; another emergency has another", () => {
		const off = (occurrence: string, subject: string) => {
			const claim = alertClaim(occurrence, subject);
			claim.facts.switches = {};
			return expectSkippedWithTask(claim, "switch_off");
		};
		const first = off("attempt_1", SUBJECT_ID);
		const second = off("attempt_2", SUBJECT_ID);
		const other = off("attempt_1", OTHER_SUBJECT_ID);
		expect(second.dedupe_key).toBe(first.dedupe_key);
		expect(other.dedupe_key).not.toBe(first.dedupe_key);
		expect(other.subject_id).toBe(OTHER_SUBJECT_ID);

		const acknowledged = alertClaim("attempt_3");
		acknowledged.facts.events.push(
			event("owner_acknowledged", addMs(NOW, -minutes(1)), {
				subject_id: SUBJECT_ID,
			}),
		);
		expect(expectSkippedWithTask(acknowledged, "stopped").dedupe_key).toBe(
			first.dedupe_key,
		);

		const dead = alertClaim("attempt_2");
		dead.row.attempts = MAX_ATTEMPTS;
		expect(ownerTasksOf(plan(dead))[0]?.dedupe_key).toBe(first.dedupe_key);
	});
});

describe("E-26: an opt_out_uncertain hold raises an owner task at once", () => {
	const UNCERTAIN = "can you stop by Friday?";
	const customerTriggers = outboundTriggerIds().filter(
		(id) => id !== OWNER_ALERT,
	);

	it.each(customerTriggers)(
		"%s: held, with one owner task naming the hold",
		(id) => {
			const claim = claimFor(id);
			if (needsPerSend(id)) claim.facts.approval = approvalOf(claim);
			expect(sendsOf(plan(claim))).toHaveLength(1);
			claim.facts.events.push(
				event("inbound_message", addMs(NOW, -hours(20)), {
					id: "msg-1",
					address: PHONE_B,
					text: UNCERTAIN,
				}),
			);
			const result = plan(claim);
			expect(sendsOf(result)).toEqual([]);
			expect(dispositions(result)).toEqual([
				{ kind: "skip", reason: "opt_out_uncertain" },
			]);
			const tasks = ownerTasksOf(result);
			expect(tasks).toHaveLength(1);
			expect(tasks[0]).toMatchObject({
				kind: "owner_task",
				reason: "opt_out_uncertain",
				detail: "opt_out_uncertain",
				trigger_id: id,
				contact_id: CONTACT_ID,
				subject_id: SUBJECT_ID,
			});
			expect(claimEffectSchema.safeParse(tasks[0]).success).toBe(true);
			const text = JSON.stringify(tasks);
			for (const secret of [UNCERTAIN, "Friday", PHONE_A, PHONE_B])
				expect(text).not.toContain(secret);
		},
	);

	it("once the owner has cleared that message by name, the send goes and no task is raised", () => {
		const claim = claimFor("estimate_day_2_5_10");
		claim.facts.events.push(
			event("inbound_message", addMs(NOW, -hours(20)), {
				id: "msg-1",
				address: PHONE_B,
				text: UNCERTAIN,
			}),
			event("owner_cleared_opt_out", addMs(NOW, -hours(2)), {
				address: PHONE_B,
				clears_event_id: "msg-1",
			}),
		);
		const result = plan(claim);
		expect(sendsOf(result)).toHaveLength(1);
		expect(ownerTasksOf(result)).toEqual([]);
	});

	it("a plain skip of a customer message raises no owner task", () => {
		for (const change of [
			(c: ClaimObj) => {
				c.facts.switches = {};
			},
			(c: ClaimObj) => {
				c.facts.consents = [];
			},
			(c: ClaimObj) => {
				c.facts.events.push(
					event("stop_keyword", addMs(NOW, -hours(2)), { address: PHONE_A }),
				);
			},
		]) {
			const claim = claimFor("estimate_day_2_5_10");
			change(claim);
			const result = plan(claim);
			expect(sendsOf(result)).toEqual([]);
			expect(ownerTasksOf(result)).toEqual([]);
		}
	});
});
