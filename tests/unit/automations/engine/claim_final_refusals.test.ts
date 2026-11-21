import { describe, expect, it } from "vitest";
import { planClaim } from "../../../../src/domain/automations/engine/claim.js";
import {
	type ClaimObj,
	claimFor,
	dispositions,
	EMAIL_A,
	OWNER_ALERT,
	ownerTasksOf,
	PHONE_A,
	PLAN_DEPS,
	refSha,
	sendsOf,
} from "../../../support/claim_world.js";
import { addMs, at, CONTACT_ID, event, hours, type Obj } from "./fixtures.js";

/*
 * Review round 3 (the last round), rulings 4, 8 and 10 of 2026-11-21 (findings CLM-22,
 * CLM-23) and the mutation gaps M25, M26 and M27: contract C1, C15 and C9.
 *
 * Ruling 8 (CLM-22). A customer's terminal skip caused by unusable data raises one normal
 * owner task, reason claim_refused, detail the skip reason; keyed per contact for an
 * address (`claim:contact:<contact id>:address_not_normalisable`), else per row
 * (`claim:<trigger>:row:<row id>:claim_refused`). Refusals on the merits stay silent.
 * Ruling 4. A listed contact address with no normal form is never sent to on the
 * candidate's channel; with ruling 8 the refusal now tells the owner.
 * Ruling 10 (CLM-23). A blank business name is sent as null.
 *
 * Wrong implementations these cases kill:
 *   R1 the round-2 planner: every one of these refusals silent (an international customer
 *      unreachable and nobody told);
 *   R2 the task keyed per subject or per trigger and reason (one systemic fault hides
 *      every contact's), or the address's task keyed per row (one task per message);
 *   R3 a refusal on the merits told to the owner (a task for every opt-out);
 *   R4 urgent, or naming the address;
 *   M26 non-ASCII input allowed (the Kelvin sign lower-cases to "k"; a no-break space
 *       or a byte-order mark trimmed away by String#trim);
 *   M27 a newline, a carriage return, a vertical tab or a form feed trimmed;
 *   N1 a blank business name sent as spaces;
 *   M25 the owner alert refusing an event it never reads because it cannot be copied.
 */

const TRIGGER = "missed_call";
/* Not planOf: its structuredClone would read the accessor of M25's event itself. */
const plan = (claim: ClaimObj) => planClaim(claim, PLAN_DEPS);
/** A customer trigger that may send by email. */
const EMAIL_TRIGGER = "review_after_completion";
const contactOf = (claim: ClaimObj): Obj =>
	at(claim.facts.candidate, "contact");
const ROW_KEY = `claim:${TRIGGER}:row:row-1:claim_refused`;
const CONTACT_KEY = `claim:contact:${CONTACT_ID}:address_not_normalisable`;

function expectRefused(claim: ClaimObj, reason: string, key: string): void {
	const result = plan(claim);
	expect(sendsOf(result)).toEqual([]);
	expect(dispositions(result)).toEqual([{ kind: "skip", reason }]);
	expect(ownerTasksOf(result)).toEqual([
		expect.objectContaining({
			kind: "owner_task",
			urgency: "normal",
			reason: "claim_refused",
			detail: reason,
			dedupe_key: key,
			trigger_id: claim.row.trigger_id,
		}),
	]);
	expect(JSON.stringify(ownerTasksOf(result))).not.toContain("2025550");
}

describe("C15 (ruling 8, CLM-22): a refusal of unusable data tells the owner once", () => {
	/* Kills R1, R2 and R4. */
	it.each([
		[
			"the claims count is 0",
			(c: ClaimObj) => {
				c.row.claims = 0;
			},
			"row_invalid",
		],
		[
			"the facts read gave no candidate",
			(c: ClaimObj) => {
				(c.facts as unknown as Obj).candidate = null;
			},
			"invalid_input",
		],
		[
			"the facts read was empty",
			(c: ClaimObj) => {
				(c as unknown as Obj).facts = {};
			},
			"invalid_input",
		],
		[
			"an event cannot be read",
			(c: ClaimObj) => {
				c.facts.events.push(
					event("delivery_receipt", "not an instant", {
						address: c.row.address,
					}),
				);
			},
			"invalid_input",
		],
		[
			"the channel is unknown",
			(c: ClaimObj) => {
				contactOf(c).channel = "fax";
			},
			"channel_unknown",
		],
		[
			"the claim instant cannot be read",
			(c: ClaimObj) => {
				c.now = "soon";
			},
			"instant_not_normalisable",
		],
	] as const)(
		"when %s: one normal task, keyed by the row",
		(_, change, reason) => {
			const claim = claimFor(TRIGGER);
			change(claim);
			expectRefused(claim, reason, ROW_KEY);
		},
	);

	/* Kills R1, R2 and ruling 4's gap: the listed raw address and the candidate's own. */
	it.each([
		["bare national digits", "2025550123"],
		["a listed address with no normal form", "(202) 555-0199"],
	] as const)(
		"a candidate address of %s is refused, with one task per contact",
		(_, address) => {
			const keys = new Set<string>();
			for (const trigger of [TRIGGER, "estimate_day_2_5_10"]) {
				const claim = claimFor(trigger);
				claim.facts.contact_addresses.push({ address, channel: "sms" });
				contactOf(claim).address = address;
				const result = plan(claim);
				expect(sendsOf(result)).toEqual([]);
				expect(dispositions(result)).toEqual([
					{ kind: "skip", reason: "address_not_normalisable" },
				]);
				expect(
					ownerTasksOf(result).map((t) => [t.reason, t.urgency, t.detail]),
				).toEqual([["claim_refused", "normal", "address_not_normalisable"]]);
				for (const task of ownerTasksOf(result)) keys.add(task.dedupe_key);
			}
			expect([...keys]).toEqual([CONTACT_KEY]);
		},
	);

	/* Kills R3. */
	it.each([
		[
			"the contact opted out",
			(c: ClaimObj) => {
				c.facts.events.push(
					event("stop_keyword", addMs(c.now, -hours(1)), {
						address: c.row.address,
					}),
				);
			},
		],
		[
			"there is no consent",
			(c: ClaimObj) => {
				c.facts.consents = [];
			},
		],
		[
			"the switch is off",
			(c: ClaimObj) => {
				c.facts.switches = {};
			},
		],
		[
			"the row was sent already",
			(c: ClaimObj) => {
				c.facts.history.push({
					...(c.facts.history[0] as Obj),
					status: "sent",
				});
			},
		],
	] as const)("a refusal on the merits stays silent: %s", (_, change) => {
		const claim = claimFor(TRIGGER);
		change(claim);
		const result = plan(claim);
		expect(sendsOf(result)).toEqual([]);
		expect(dispositions(result)).toMatchObject([{ kind: "skip" }]);
		expect(ownerTasksOf(result)).toEqual([]);
	});
});

describe("C1 (M26, M27): printable ASCII only; only ASCII space and tab are trimmed", () => {
	/* Kills M26 (with ruling 8's task). */
	it.each([
		["sms", "a number ending in a no-break space", `${PHONE_A} `],
		["sms", "a number after a byte-order mark", `﻿${PHONE_A}`],
		["sms", "a number with full-width digits", "+1２０２５５５０１２３"],
		[
			"email",
			"an email with the Kelvin sign",
			"pat.example@example.Kom".replace("Kom", "Ka"),
		],
		[
			"email",
			"an email holding the Kelvin sign in its name",
			"Kelvin@example.com",
		],
		["email", "a non-ASCII email", "josé@example.com"],
		["email", "an email ending in a no-break space", `${EMAIL_A} `],
	] as const)(
		"on %s, %s is address_not_normalisable, with its task",
		(channel, _, address) => {
			const claim = claimFor(channel === "email" ? EMAIL_TRIGGER : TRIGGER, {
				channel,
			});
			contactOf(claim).address = address;
			expectRefused(claim, "address_not_normalisable", CONTACT_KEY);
		},
	);

	/* Kills M27. */
	it.each([
		["sms", ` \t${PHONE_A} \t`],
		["email", `\t ${EMAIL_A.toUpperCase()}  `],
	] as const)("on %s, %j is trimmed and sent", (channel, address) => {
		const claim = claimFor(channel === "email" ? EMAIL_TRIGGER : TRIGGER, {
			channel,
		});
		contactOf(claim).address = address;
		expect(sendsOf(plan(claim))).toHaveLength(1);
	});

	it.each(["\n", "\r", "\v", "\f", "\r\n"])(
		"a number followed by %j is refused",
		(tail) => {
			const claim = claimFor(TRIGGER);
			contactOf(claim).address = `${PHONE_A}${tail}`;
			expectRefused(claim, "address_not_normalisable", CONTACT_KEY);
		},
	);
});

describe("C9 (ruling 10, CLM-23): a blank business name is sent as null", () => {
	/* Kills N1. */
	it.each(["", "   ", "\t", " \t "])(
		"the owner alert with a business name of %j is sent with no sender",
		(name) => {
			const claim = claimFor(OWNER_ALERT);
			claim.facts.business.name = name;
			const sends = sendsOf(plan(claim));
			expect(sends).toHaveLength(1);
			expect(sends[0]?.payload.sender).toBeNull();
			expect(sends[0]?.payload_hash).toBe(
				refSha(sends[0]?.payload as unknown as Obj),
			);
		},
	);

	it("a business name with words is the sender, as given", () => {
		const claim = claimFor(OWNER_ALERT);
		claim.facts.business.name = " Example Renovations ";
		expect(sendsOf(plan(claim))[0]?.payload.sender).toBe(
			" Example Renovations ",
		);
	});
});

describe("CLM-12 (M25): the alert goes past an event it never reads", () => {
	const uncopyable = (): Obj =>
		Object.defineProperty(
			{ kind: "inbound_message", at: "2026-11-16T16:00:00.000Z" },
			"note",
			{
				enumerable: true,
				get() {
					throw new Error("unreadable");
				},
			},
		) as Obj;

	/* Kills M25. */
	it("an owner alert with an uncopyable event still goes, with no task", () => {
		const claim = claimFor(OWNER_ALERT);
		claim.facts.events.push(uncopyable());
		const result = plan(claim);
		expect(sendsOf(result)).toHaveLength(1);
		expect(ownerTasksOf(result)).toEqual([]);
	});

	it("a customer claim with the same event is invalid_input, and the owner is told", () => {
		const claim = claimFor(TRIGGER);
		claim.facts.events.push(uncopyable());
		expectRefused(claim, "invalid_input", ROW_KEY);
	});
});
