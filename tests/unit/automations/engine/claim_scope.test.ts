import { describe, expect, it } from "vitest";
import { planClaim } from "../../../../src/domain/automations/engine/claim.js";
import {
	type ClaimObj,
	claimFor,
	dispositions,
	EMAIL_A,
	EMAIL_OTHER,
	PHONE_A,
	PHONE_B,
	PHONE_C,
	PLAN_DEPS,
	planOf,
	referenceDecision,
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
	OTHER_SUBJECT_ID,
	SUBJECT_ID,
} from "./fixtures.js";

/*
 * E-24: events are scoped to the contact across ALL of its addresses before they reach
 * the engine (the engine does not filter by contact). Another contact's events never
 * reach it; an opt-out on any of the contact's addresses is seen.
 *
 * Ruling (contract C3), for the coordinator to confirm. For a customer trigger an event
 * reaches the engine when
 *   (a) its contact_id is the candidate's contact (whatever address it carries, an old
 *       one included), or
 *   (b) its address is one of the contact's addresses: `contact_addresses` and the
 *       candidate's own. This holds even when the event names another contact: a STOP
 *       from a number ends everything to that number (E-04), so a shared number's STOP is
 *       seen by everyone who has that number, or
 *   (c) it names neither a contact nor an address: nothing says it is someone else's, so
 *       it is not hidden from the engine (fail closed).
 * Every other event is another contact's and is left out.
 * The list of the contact's addresses must itself be readable: absent, null or not a
 * list, it is never read as "no other addresses" and nothing is sent.
 *
 * The contact here has three addresses (PHONE_A, PHONE_B, EMAIL_A); the other contact
 * has PHONE_C and EMAIL_OTHER.
 *
 * Wrong implementations these cases must kill:
 *   M1 filters events by the candidate's address instead of by contact (cases "seen" 1-6);
 *   M2 filters by contact_id only, so an event that carries only an address is lost;
 *   M3 does not filter at all: another contact's STOP, reply, complaint or erasure stops
 *      this contact's message (cases "not seen");
 *   M4 drops an event that names nobody.
 *
 * RE-FROZEN 2026-11-21 by review round 3, rulings 1 and 2 (contract C3 amended again; the
 * new pins are in claim_final_scope.test.ts). Rule (c) above is gone: an event whose
 * address is absent and that does not name this contact is UNATTRIBUTED. It never reaches
 * the engine; it is kept only when opt-out-relevant, and then holds as the bounded
 * opt_out_uncertain with its own task. So two cases moved:
 *   - "9. a complaint that names neither a contact nor an address (rule c)" (was SEEN,
 *     reason stopped) is now among the events NOT seen: a complaint is not
 *     opt-out-relevant (ruling 2 a);
 *   - "an opt-out naming the other contact and no address" (was NOT seen) is
 *     unattributed and opt-out-relevant: it holds, pinned in claim_final_scope.test.ts.
 */

const TRIGGER = "estimate_day_2_5_10";
const EMAIL_TRIGGER = "review_after_completion";
const EARLIER = addMs(NOW, -hours(30));
/** After the candidate started (an hour before NOW): a reply then is a stop condition. */
const RECENT = addMs(NOW, -minutes(20));

const plan = (claim: ClaimObj) => planOf(planClaim, claim);

function expectSkip(claim: ClaimObj, reason: string): void {
	/* The fixture itself: the reference engine input gives this skip. */
	expect(referenceDecision(claim)).toMatchObject({ outcome: "skip", reason });
	const result = plan(claim);
	expect(sendsOf(result)).toEqual([]);
	expect(dispositions(result)).toEqual([{ kind: "skip", reason }]);
	expect(result.decision).toEqual(referenceDecision(claim));
}

function expectSend(claim: ClaimObj): void {
	expect(referenceDecision(claim).outcome).toBe("send");
	const result = plan(claim);
	expect(sendsOf(result)).toHaveLength(1);
	expect(dispositions(result)).toHaveLength(1);
	expect(result.decision).toEqual(referenceDecision(claim));
}

interface Case {
	name: string;
	events: Obj[];
	reason: string;
}

const SEEN: Case[] = [
	{
		name: "1. a STOP keyword on the contact's second number, naming the contact",
		events: [
			event("stop_keyword", EARLIER, {
				address: PHONE_B,
				contact_id: CONTACT_ID,
			}),
		],
		reason: "opted_out",
	},
	{
		name: "2. an opt-out on the contact's email, naming no contact",
		events: [event("opt_out", EARLIER, { address: EMAIL_A })],
		reason: "opted_out",
	},
	{
		name: "3. the word STOP texted from the contact's second number, naming no contact",
		events: [
			event("inbound_message", EARLIER, { address: PHONE_B, text: "Stop." }),
		],
		reason: "opted_out",
	},
	{
		name: "4. an opt-out naming the contact on a number it no longer has",
		events: [
			event("opt_out", EARLIER, {
				address: "+12025550155",
				contact_id: CONTACT_ID,
			}),
		],
		reason: "opted_out",
	},
	{
		name: "5. an opt-out naming the contact and no address",
		events: [event("opt_out", EARLIER, { contact_id: CONTACT_ID })],
		reason: "opted_out",
	},
	{
		name: "6. the owner's console opt-out on the contact's email",
		events: [
			event("owner_console_opt_out", EARLIER, {
				address: EMAIL_A,
				contact_id: CONTACT_ID,
			}),
		],
		reason: "opted_out",
	},
	{
		name: "7. words that may be a STOP from the contact's email",
		events: [
			event("inbound_message", EARLIER, {
				id: "msg-7",
				address: EMAIL_A,
				text: "can you stop by Friday?",
			}),
		],
		reason: "opt_out_uncertain",
	},
	{
		name: "8. a reply from the contact's second number after the sequence started",
		events: [event("reply", RECENT, { address: PHONE_B })],
		reason: "stopped",
	},
	{
		name: "10. a STOP from the contact's own number recorded under another contact (rule b: a shared number)",
		events: [
			event("stop_keyword", EARLIER, {
				address: PHONE_A,
				contact_id: OTHER_CONTACT_ID,
			}),
		],
		reason: "opted_out",
	},
	{
		name: "11. a bounce of the candidate's number recorded under another contact",
		events: [
			event("invalid_number_or_bounce", EARLIER, {
				address: PHONE_A,
				contact_id: OTHER_CONTACT_ID,
			}),
		],
		reason: "address_unusable",
	},
	{
		name: "12. the contact's erasure, naming the contact and no address",
		events: [event("contact_deleted", EARLIER, { contact_id: CONTACT_ID })],
		reason: "contact_erased",
	},
];

const OTHERS_EVENTS: Array<{ name: string; event: Obj }> = [
	{
		name: "a STOP keyword from the other contact's number",
		event: event("stop_keyword", EARLIER, {
			address: PHONE_C,
			contact_id: OTHER_CONTACT_ID,
		}),
	},
	{
		name: "an opt-out on another number, naming no contact",
		event: event("opt_out", EARLIER, { address: PHONE_C }),
	},
	/* Re-frozen (round 3, ruling 2 a): was SEEN case 9, reason stopped. */
	{
		name: "a complaint that names neither a contact nor an address (unattributed, not opt-out-relevant)",
		event: event("complaint_open", EARLIER),
	},
	{
		name: "the word STOP emailed by the other contact",
		event: event("inbound_message", EARLIER, {
			address: EMAIL_OTHER,
			contact_id: OTHER_CONTACT_ID,
			text: "STOP",
		}),
	},
	{
		name: "words that may be a STOP from the other contact",
		event: event("inbound_message", EARLIER, {
			id: "msg-other",
			address: PHONE_C,
			contact_id: OTHER_CONTACT_ID,
			text: "please cancel it",
		}),
	},
	{
		name: "the other contact's reply after this sequence started",
		event: event("reply", RECENT, {
			address: PHONE_C,
			contact_id: OTHER_CONTACT_ID,
		}),
	},
	{
		name: "the other contact's reply naming this very subject",
		event: event("reply", RECENT, {
			address: PHONE_C,
			contact_id: OTHER_CONTACT_ID,
			subject_id: SUBJECT_ID,
		}),
	},
	{
		name: "the other contact's open complaint",
		event: event("complaint_open", EARLIER, { contact_id: OTHER_CONTACT_ID }),
	},
	{
		name: "the other contact's erasure",
		event: event("contact_deleted", EARLIER, { contact_id: OTHER_CONTACT_ID }),
	},
	{
		name: "a bounce of the other contact's number",
		event: event("invalid_number_or_bounce", EARLIER, {
			address: PHONE_C,
			contact_id: OTHER_CONTACT_ID,
		}),
	},
	{
		name: "a bounce naming the other contact and no address",
		event: event("invalid_number_or_bounce", EARLIER, {
			contact_id: OTHER_CONTACT_ID,
		}),
	},
	{
		name: "the other contact's lead marked lost",
		event: event("owner_marked_lost", RECENT, {
			contact_id: OTHER_CONTACT_ID,
			subject_id: OTHER_SUBJECT_ID,
		}),
	},
	{
		name: "the owner's console opt-out of the other contact",
		event: event("owner_console_opt_out", EARLIER, {
			address: PHONE_C,
			contact_id: OTHER_CONTACT_ID,
		}),
	},
];

describe("E-24: what happened on any of the contact's addresses is seen", () => {
	it.each(SEEN)("seen: $name", ({ events, reason }) => {
		const claim = claimFor(TRIGGER);
		claim.facts.events.push(...events);
		expectSkip(claim, reason);
	});

	it("an email candidate is stopped by a STOP from the same contact's phone", () => {
		const claim = claimFor(EMAIL_TRIGGER, { channel: "email" });
		claim.facts.events.push(
			event("inbound_message", EARLIER, { address: PHONE_A, text: "STOP" }),
		);
		expectSkip(claim, "opted_out");
	});

	it("a STOP is seen wherever it stands among many events of other contacts", () => {
		for (const position of [0, 5, OTHERS_EVENTS.length]) {
			const claim = claimFor(TRIGGER);
			const events = OTHERS_EVENTS.map((o) => o.event);
			events.splice(
				position,
				0,
				event("stop_keyword", EARLIER, { address: PHONE_B }),
			);
			claim.facts.events.push(...events);
			expectSkip(claim, "opted_out");
		}
	});
});

describe("E-24: another contact's events never reach the engine", () => {
	it.each(OTHERS_EVENTS)("not seen: $name", ({ event: other }) => {
		const claim = claimFor(TRIGGER);
		claim.facts.events.push(other);
		expectSend(claim);
	});

	it("with every one of them at once the decision is exactly the one with no events", () => {
		const claim = claimFor(TRIGGER);
		const quiet = plan(claim);
		claim.facts.events.push(...OTHERS_EVENTS.map((o) => o.event));
		const noisy = plan(claim);
		expect(sendsOf(noisy)).toHaveLength(1);
		expect(noisy.decision).toEqual(quiet.decision);
		expect(noisy.effects).toEqual(quiet.effects);
	});

	it("another contact's opt-in does not lift this contact's STOP", () => {
		const claim = claimFor(TRIGGER);
		claim.facts.events.push(
			event("stop_keyword", addMs(NOW, -hours(10)), { address: PHONE_B }),
			event("opt_in", addMs(NOW, -hours(5)), {
				address: PHONE_C,
				contact_id: OTHER_CONTACT_ID,
			}),
			event("opt_in", addMs(NOW, -hours(4)), { contact_id: OTHER_CONTACT_ID }),
		);
		expectSkip(claim, "opted_out");
	});

	it("the contact's own later opt-in on that address does lift it (the scoped list keeps opt-ins)", () => {
		const claim = claimFor(TRIGGER);
		claim.facts.events.push(
			event("stop_keyword", addMs(NOW, -hours(10)), { address: PHONE_B }),
			event("opt_in", addMs(NOW, -hours(5)), { address: PHONE_B }),
		);
		/* Consent from before the STOP is void; one recorded after it stands. */
		claim.facts.consents = [
			consentRecord({
				id: "consent-after",
				address: PHONE_A,
				recorded_at: addMs(NOW, -hours(4)),
			}),
		];
		expectSend(claim);
	});
});

describe("E-24: the contact's address list must be readable", () => {
	it.each([
		["absent", undefined],
		["null", null],
		["text", PHONE_B],
		["an object", { 0: { address: PHONE_B, channel: "sms" }, length: 1 }],
		["a number", 3],
	] as const)(
		/*
		 * Rewritten for ruling 4 of review round 2 (C12): this was any skip; an unreadable
		 * list the trigger needs is now the fault facts_incomplete, retried.
		 */
		"a contact_addresses that is %s is not read as an empty list: nothing is sent, the fault facts_incomplete",
		(_, value) => {
			const claim = claimFor(TRIGGER) as unknown as {
				facts: Record<string, unknown>;
			};
			if (value === undefined) delete claim.facts.contact_addresses;
			else claim.facts.contact_addresses = value;
			const result = planClaim(claim, PLAN_DEPS);
			expect(sendsOf(result)).toEqual([]);
			expect(dispositions(result)).toEqual([
				{ kind: "failed", fault: "facts_incomplete" },
			]);
		},
	);

	it("an empty list is a contact with no other address: the candidate's own address is still its", () => {
		const claim = claimFor(TRIGGER);
		claim.facts.contact_addresses = [];
		expectSend(claim);
		claim.facts.events.push(
			event("stop_keyword", EARLIER, { address: PHONE_A }),
		);
		expectSkip(claim, "opted_out");
	});
});
