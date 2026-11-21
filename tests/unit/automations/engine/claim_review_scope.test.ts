import { describe, expect, it } from "vitest";
import { planClaim } from "../../../../src/domain/automations/engine/claim.js";
import {
	type ClaimObj,
	claimFor,
	dispositions,
	EMAIL_A,
	EMAIL_OTHER,
	faultsOf,
	ownerTasksOf,
	PHONE_A,
	PHONE_B,
	PHONE_C,
	PLAN_DEPS,
	planOf,
	sendsOf,
} from "../../../support/claim_world.js";
import {
	addMs,
	CONTACT_ID,
	consentRecord,
	event,
	hours,
	minutes,
	NOW,
	type Obj,
	OTHER_CONTACT_ID,
} from "./fixtures.js";

/*
 * Review round 2, ruling 1 (finding CLM-1, High): contract C3 as amended on 2026-11-21.
 *
 * C3 said an event that names an address which is not one of the contact's "is another
 * contact's and is left out". With C2 leaving an address that has no normal form as it
 * is, a STOP from "2025550123" (bare digits: how numbers without a country are stored
 * elsewhere in this codebase by design) or from "Pat Example <pat@example.com>" was left
 * out, and the message went to a person who had opted out.
 *
 * The amended rule (claim_contract.ts C3): an event reaches the engine UNLESS it is shown
 * to be another contact's. It is kept when it names the contact, when its address in
 * normal form is one of the contact's, when it is no readable record, or when it names
 * no contact and its address has NO normal form ("an opt-out we cannot attribute holds
 * everyone it could belong to"). It is left out only when it names ANOTHER contact (and
 * its address is none of this contact's), or names no contact and its address has a
 * normal form that is none of the contact's. "Has a normal form" is decided by the rule
 * C2 picks for the address (email when it holds "@", else phone), whatever the
 * candidate's channel.
 *
 * Wrong implementations these cases kill:
 *   X1 the first round's C3: an un-normalisable address that names nobody is left out
 *      (the implementation at edcb2b5; every case of the first describe sends);
 *   X2 the over-broad repair: every un-normalisable event is kept, even one that names
 *      another contact (the second describe);
 *   X3 "has a normal form" read under the candidate's channel only: another person's
 *      email, normalisable, would hold an sms candidate;
 *   R36 the contact's listed addresses not normalised (a STOP from +12025550188 is not
 *      seen when the list holds "+1 (202) 555-0188");
 *   R25 an event that cannot be read is dropped instead of handed to the engine;
 *   R27 a listed contact address without an address is tolerated (ruling 4 makes it the
 *      fault facts_incomplete, C12);
 *   R35 the copy of an event drops its non-enumerable fields (the engine reads them);
 *   R31 an over-long text of any kind holds, not only the contact's inbound words (C2).
 *
 * RE-FROZEN 2026-11-21 by review round 3, rulings 1 and 2 (CLM-15, CLM-16; contract C3 as
 * amended again; the new pins are in claim_final_scope.test.ts). Every event of the first
 * two describes is now UNATTRIBUTED: its address has no normal form and it does not name
 * this contact. Such an event never reaches the engine, so it is never a definite skip:
 * where the decision without it would send, the plan is the skip opt_out_uncertain with
 * one owner task per event (reason opt_out_unattributed). So: the cases that expected
 * opted_out now expect that hold; the X2 cases (naming another contact) are held too
 * (ruling 1 struck "whether or not its address has a normal form"); and the same-text
 * opt-in no longer lifts (ruling 2 b: an unattributed opt_in lifts nothing).
 */

const TRIGGER = "missed_call";
const TWO_HOURS_AGO = addMs(NOW, -hours(2));

const plan = (claim: ClaimObj) => planOf(planClaim, claim);

/** The review's reproductions (CLM-1 table) and the differential's seeds 139547, 438501. */
const NO_NORMAL_FORM = [
	"2025550123",
	"(202) 555-0123",
	"12025550123",
	"001 202 555 0123",
	"+1 1 202 555 0123",
	"+1-1 202 555 0123",
	"+1 202 555 0123 ext 5",
	"tel:+12025550123",
	"＋１２０２５５５０１２３",
	"Pat Example <pat.example@example.com>",
	"<pat.example@example.com>",
	"mailto:pat.example@example.com",
	"pat.example@example.com.",
	/* An email under neither rule: no domain of two labels. */
	"pat.example@example",
	/* Longer than any address input is read (C1): no normal form either. */
	`+1${" ".repeat(400)}2025550123`,
] as const;

/** The kinds of opt-out the review reproduced, and what the engine makes of each. */
const OPT_OUTS = [
	[
		"a stop_keyword",
		(address: string) => event("stop_keyword", TWO_HOURS_AGO, { address }),
		"opted_out",
	],
	[
		"an opt_out",
		(address: string) => event("opt_out", TWO_HOURS_AGO, { address }),
		"opted_out",
	],
	[
		"an inbound STOP",
		(address: string) =>
			event("inbound_message", TWO_HOURS_AGO, { address, text: "STOP" }),
		"opted_out",
	],
	[
		"an uncertain inbound STOP",
		(address: string) =>
			event("inbound_message", TWO_HOURS_AGO, {
				id: "msg-x",
				address,
				text: "can you stop by Friday?",
			}),
		"opt_out_uncertain",
	],
] as const;

/**
 * No send: the one skip for `reason`. `by` says who holds: the engine (its decision is
 * that skip) or the planner's own hold for an over-long text (C2: the engine's decision
 * stands beside it, whatever it was).
 */
function expectHeld(
	claim: ClaimObj,
	reason: string,
	by: "engine" | "planner" = "engine",
): void {
	const result = plan(claim);
	expect(sendsOf(result)).toEqual([]);
	expect(dispositions(result)).toEqual([{ kind: "skip", reason }]);
	if (by === "engine")
		expect(result.decision).toMatchObject({ outcome: "skip", reason });
	expect(ownerTasksOf(result)).toHaveLength(
		reason === "opt_out_uncertain" ? 1 : 0,
	);
}

/**
 * Round 3, ruling 2 b: the planner's hold for unattributed events. No send; the skip
 * opt_out_uncertain; the engine's own decision (made without the events) is a send; and
 * the tasks are the unattributed ones (one per distinct key; these events carry no id, so
 * one, keyed by the row).
 */
function expectHeldUnattributed(claim: ClaimObj): void {
	const result = plan(claim);
	expect(sendsOf(result)).toEqual([]);
	expect(dispositions(result)).toEqual([
		{ kind: "skip", reason: "opt_out_uncertain" },
	]);
	expect(result.decision).toMatchObject({ outcome: "send" });
	expect(ownerTasksOf(result).map((t) => t.reason)).toEqual([
		"opt_out_unattributed",
	]);
}

function expectSent(claim: ClaimObj): void {
	const result = plan(claim);
	expect(sendsOf(result)).toHaveLength(1);
	expect(result.decision).toMatchObject({ outcome: "send" });
}

describe("C3 amended (ruling 1): an opt-out whose address has no normal form and names no contact is seen", () => {
	/* Kills X1. Each row of the review's table, as a fixed input: none of them is a send. */
	/* Re-frozen (round 3, ruling 2 b): each case was expectHeld(claim, reason), the engine's own skip. */
	describe.each(OPT_OUTS)("%s", (_, make) => {
		it.each(NO_NORMAL_FORM)("from %j holds the contact", (address) => {
			const claim = claimFor(TRIGGER);
			expectSent(claim);
			claim.facts.events.push(make(address));
			expectHeldUnattributed(claim);
		});
	});

	it.each([
		["contact_id null", null],
		["contact_id empty", ""],
		["contact_id not text", 42],
	] as const)(
		"an event whose %s names no contact: its un-normalisable address holds too",
		(_, contactId) => {
			const claim = claimFor(TRIGGER);
			claim.facts.events.push(
				event("stop_keyword", TWO_HOURS_AGO, {
					address: "2025550123",
					contact_id: contactId,
				}),
			);
			/* Re-frozen (round 3, ruling 2 b): was expectHeld(claim, "opted_out"). */
			expectHeldUnattributed(claim);
		},
	);

	it("an email candidate is held by a STOP from a display-name form of any address", () => {
		const claim = claimFor("review_after_completion", { channel: "email" });
		expectSent(claim);
		claim.facts.events.push(
			event("stop_keyword", TWO_HOURS_AGO, {
				address: "Pat Example <pat.example@example.com>",
			}),
		);
		/* Re-frozen (round 3, ruling 2 b): was expectHeld(claim, "opted_out"). */
		expectHeldUnattributed(claim);
	});

	it("an over-long inbound text from an address with no normal form holds the contact too (C2 with C3)", () => {
		const claim = claimFor(TRIGGER);
		claim.facts.events.push(
			event("inbound_message", TWO_HOURS_AGO, {
				id: "long-1",
				address: "(202) 555-0123",
				text: "thanks for the estimate ".repeat(400),
			}),
		);
		expectHeld(claim, "opt_out_uncertain", "planner");
	});

	/*
	 * Re-frozen (round 3, ruling 2 b and c): this was "such an event is still lifted as any
	 * is: a later opt-in from the same text clears the STOP", ending expectSent(claim). An
	 * unattributed opt_in lifts nothing; only the owner's clearing by id does
	 * (claim_final_clearing.test.ts).
	 */
	it("such an event is NOT lifted by a later opt-in from the same text: still held, with its task", () => {
		const claim = claimFor(TRIGGER);
		claim.facts.events.push(
			event("stop_keyword", TWO_HOURS_AGO, { address: "2025550123" }),
			event("opt_in", addMs(NOW, -hours(1)), { address: "2025550123" }),
		);
		/* Consent from before the STOP is void (stops.ts consentVoidUntil); one after it stands. */
		claim.facts.consents = [
			consentRecord({
				id: "consent-after",
				address: PHONE_A,
				recorded_at: addMs(NOW, -minutes(30)),
			}),
		];
		expectHeldUnattributed(claim);
	});
});

describe("C3 amended (ruling 1): the repair is bounded", () => {
	/*
	 * Re-frozen (round 3, ruling 1, CLM-15): this was "an un-normalisable opt-out from %j
	 * naming another contact does not hold this one", ending expectSent(claim) (it killed
	 * X2). Ruling 1 makes such an event UNATTRIBUTED: an address with no normal form cannot
	 * show it is another's, so it holds this contact too, as the bounded hold (one task, no
	 * definite skip). It now kills the round-2 code (which sends) and FIX-A (opted_out).
	 */
	it.each(NO_NORMAL_FORM)(
		"an un-normalisable opt-out from %j naming another contact holds this one too, as unattributed",
		(address) => {
			const claim = claimFor(TRIGGER);
			claim.facts.events.push(
				event("stop_keyword", TWO_HOURS_AGO, {
					address,
					contact_id: OTHER_CONTACT_ID,
				}),
				event("inbound_message", TWO_HOURS_AGO, {
					address,
					contact_id: OTHER_CONTACT_ID,
					text: "STOP",
				}),
			);
			expectHeldUnattributed(claim);
		},
	);

	/* Kills X3: another person's address that HAS a normal form names that person. */
	it.each([
		["another number", PHONE_C],
		["another number, written with separators", "+1 (202) 555-0177"],
		["another person's email, for an sms candidate", EMAIL_OTHER],
		["another person's email, in capitals", "  SAM.OTHER@EXAMPLE.COM "],
	] as const)(
		"an opt-out from %s that names no contact is left out",
		(_, address) => {
			const claim = claimFor(TRIGGER);
			claim.facts.events.push(
				event("stop_keyword", TWO_HOURS_AGO, { address }),
			);
			expectSent(claim);
		},
	);

	it("an event naming this contact holds whatever its address (rule a)", () => {
		const claim = claimFor(TRIGGER);
		claim.facts.events.push(
			event("opt_out", TWO_HOURS_AGO, {
				address: "Sam Other <sam.other@example.com>",
				contact_id: CONTACT_ID,
			}),
		);
		expectHeld(claim, "opted_out");
	});

	it("an event naming another contact from one of THIS contact's addresses still holds (rule b)", () => {
		const claim = claimFor(TRIGGER);
		claim.facts.events.push(
			event("stop_keyword", TWO_HOURS_AGO, {
				address: "+1 (202) 555-0188",
				contact_id: OTHER_CONTACT_ID,
			}),
		);
		expectHeld(claim, "opted_out");
	});
});

describe("C2, C3: the contact's own addresses are compared in normal form (R36)", () => {
	/* Kills R36: the listed address must be normalised before it is compared. */
	it.each([
		["+1 (202) 555-0188", PHONE_B],
		["+1 202-555-0188", "+1.202.555.0188"],
		[" +12025550188 ", PHONE_B],
	] as const)(
		"a listed address written %j still scopes a STOP from %j to the contact",
		(listed, from) => {
			const claim = claimFor(TRIGGER);
			claim.facts.contact_addresses = [
				{ address: PHONE_A, channel: "sms" },
				{ address: listed, channel: "sms" },
			];
			claim.facts.events.push(
				event("stop_keyword", TWO_HOURS_AGO, { address: from }),
			);
			expectHeld(claim, "opted_out");
		},
	);

	it("a listed email in capitals still scopes a STOP from its lower-case form", () => {
		const claim = claimFor(TRIGGER);
		claim.facts.contact_addresses = [
			{ address: PHONE_A, channel: "sms" },
			{ address: " Pat.Second@Example.COM ", channel: "email" },
		];
		claim.facts.events.push(
			event("stop_keyword", TWO_HOURS_AGO, {
				address: "pat.second@example.com",
				contact_id: OTHER_CONTACT_ID,
			}),
		);
		expectHeld(claim, "opted_out");
	});

	it("the candidate's own address in another form scopes its events too", () => {
		const claim = claimFor(TRIGGER);
		claim.facts.events.push(
			event("stop_keyword", TWO_HOURS_AGO, {
				address: "+1 (202) 555-0123",
				contact_id: OTHER_CONTACT_ID,
			}),
		);
		expectHeld(claim, "opted_out");
		const email = claimFor("review_after_completion", { channel: "email" });
		email.facts.events.push(
			event("stop_keyword", TWO_HOURS_AGO, {
				address: ` ${EMAIL_A.toUpperCase()} `,
				contact_id: OTHER_CONTACT_ID,
			}),
		);
		expectHeld(email, "opted_out");
	});
});

describe("C3: what cannot be read is never dropped (R25, R27, R35)", () => {
	/* Kills R25: an unreadable event is handed on (the engine refuses it), never dropped. */
	it.each(["address", "contact_id", "kind", "text"])(
		"an event whose %s cannot be read is not dropped: nothing is sent",
		(key) => {
			const claim = claimFor(TRIGGER);
			const unreadable = Object.defineProperty(
				{ kind: "stop_keyword", at: TWO_HOURS_AGO, address: "2025550123" },
				key,
				{
					enumerable: true,
					configurable: true,
					get() {
						throw new Error("unreadable");
					},
				},
			);
			(claim.facts.events as unknown[]).push(unreadable);
			const result = planClaim(claim, PLAN_DEPS);
			expect(sendsOf(result)).toEqual([]);
			expect(dispositions(result)).toHaveLength(1);
		},
	);

	/* Kills R27 (with ruling 4: an unreadable list item is the fault facts_incomplete). */
	it.each([
		["an item without an address", { channel: "sms" }],
		["an item with an empty address", { address: "", channel: "sms" }],
		[
			"an item whose address is not text",
			{ address: 2025550188, channel: "sms" },
		],
		["an item that is null", null],
		["an item that is bare text", PHONE_B],
	] as const)(
		"contact_addresses holding %s is not read as 'no such address': the fault facts_incomplete",
		(_, item) => {
			const claim = claimFor(TRIGGER);
			(claim.facts.contact_addresses as unknown[]).push(item);
			const result = plan(claim);
			expect(sendsOf(result)).toEqual([]);
			expect(dispositions(result)).toEqual([
				{ kind: "failed", fault: "facts_incomplete" },
			]);
			expect(faultsOf(result)).toHaveLength(1);
			expect(ownerTasksOf(result)).toEqual([]);
		},
	);

	/* Kills R35: the engine reads an event's non-enumerable fields, so the copy must keep them. */
	it.each(["kind", "address", "at"])(
		"a STOP whose %s is not enumerable is read as the engine reads it: opted_out",
		(key) => {
			const claim = claimFor(TRIGGER);
			const stop: Record<string, unknown> = {
				kind: "stop_keyword",
				at: TWO_HOURS_AGO,
				address: PHONE_B,
			};
			Object.defineProperty(stop, key, {
				value: stop[key],
				enumerable: false,
				writable: true,
				configurable: true,
			});
			(claim.facts.events as unknown[]).push(stop);
			const result = planClaim(claim, PLAN_DEPS);
			expect(sendsOf(result)).toEqual([]);
			expect(dispositions(result)).toEqual([
				{ kind: "skip", reason: "opted_out" },
			]);
		},
	);
});

describe("C2: only the contact's own inbound words hold when over-long (R31)", () => {
	const LONG = "a".repeat(5000);

	/* Kills R31: the hold is for the inbound kinds only; other kinds are cut and judged. */
	it.each([
		["booked", { contact_id: CONTACT_ID }],
		["complaint_open", { address: PHONE_A }],
		["opt_in", { address: PHONE_A }],
	] as const)(
		"an over-long text on a %s event does not hold the contact",
		(kind, who) => {
			const claim = claimFor(TRIGGER);
			claim.facts.events.push(
				event(kind, TWO_HOURS_AGO, { ...(who as Obj), text: LONG }),
			);
			expectSent(claim);
		},
	);

	it.each(["inbound_message", "reply", "inbound_contact"])(
		"an over-long text of the inbound kind %s from the contact holds it",
		(kind) => {
			const claim = claimFor(TRIGGER);
			claim.facts.events.push(
				event(kind, TWO_HOURS_AGO, { address: PHONE_B, text: LONG }),
			);
			expectHeld(claim, "opt_out_uncertain", "planner");
		},
	);
});
