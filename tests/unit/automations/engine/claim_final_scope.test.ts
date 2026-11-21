import { describe, expect, it } from "vitest";
import { planClaim } from "../../../../src/domain/automations/engine/claim.js";
import { UNATTRIBUTED_EVENT_KEY_PREFIX } from "../../../../src/domain/automations/engine/claim_contract.js";
import {
	approvalOf,
	atInstant,
	type ClaimObj,
	claimFor,
	dispositions,
	EMAIL_OTHER,
	keyOfCandidate,
	NIGHT,
	ownerTasksOf,
	ownHistoryRow,
	PHONE_C,
	planOf,
	referenceDecision,
	sendsOf,
	spyHasher,
} from "../../../support/claim_world.js";
import {
	addMs,
	at,
	CONTACT_ID,
	event,
	hours,
	NOW,
	type Obj,
	OTHER_CONTACT_ID,
	SUBJECT_ID,
} from "./fixtures.js";

/*
 * Review round 3 (the last round), rulings 1, 2 and 4 of 2026-11-21 (findings CLM-15 and
 * CLM-16, both High): contract C3 as amended again.
 *
 * Ruling 1. An event is ATTRIBUTED to this contact when it names this contact, or its
 * address has a normal form that is one of the contact's normal forms; it is ANOTHER'S
 * (left out) only when its address has a normal form that is none of the contact's and it
 * does not name this contact; EVERY other event is UNATTRIBUTED (address absent, not text,
 * empty or with no normal form; naming no contact or another contact).
 * Ruling 2. An unattributed event never reaches the engine. It is kept only when
 * opt-out-relevant (a definite opt-out kind, opt_in, or inbound words that are a STOP, an
 * uncertain STOP or over-long). The planner decides without it; when that decision would
 * send, defer or ask for approval and a kept event (not an opt_in) stands un-cleared, the
 * plan is the skip opt_out_uncertain with one task per event, keyed by the event. Only the
 * owner's clearing by id lifts it. A refusal without it stands unchanged. The owner alert
 * is never held by it.
 *
 * Wrong implementations these cases kill:
 *   U1 the round-2 C3: an event naming another contact is left out whatever its address
 *      (the CLM-15 rows: a no-break space or a BOM on this contact's own number);
 *   U2 FIX-A: unattributed events handed to the engine (a definite opted_out, no task per
 *      event, consent voided, an ordinary reply `stopped`);
 *   U3 every unattributed event kept and holding, relevant or not;
 *   U4 the hold for a send only (a deferral or an approval request goes on);
 *   U5 the hold laid over a refusal (its reason or its tasks changed);
 *   U6 the task keyed per row or trigger (a thousand claims, a thousand tasks), or naming
 *      a contact or subject;
 *   U8 a listed address with no normal form still attributes events of that very text;
 *   U10 the hasher asked before the hold.
 * The owner's clearing (ruling 2 c) and the owner alert (2 d, U9) are in
 * claim_final_clearing.test.ts.
 */

const TRIGGER = "missed_call";
const TIER4 = "referral_after_job";
const AGO = addMs(NOW, -hours(1));
/** A stranger's number in a form with no normal form (bare national digits). */
const STRANGER = "2025550166";

const plan = (claim: ClaimObj) => planOf(planClaim, claim);
const stop = (extra: Obj) => event("stop_keyword", AGO, extra);

/** The one task the ruling asks for, per unattributed event with a safe id. */
function eventTask(id: string): Obj {
	return {
		kind: "owner_task",
		urgency: "normal",
		reason: "opt_out_unattributed",
		detail: "opt_out_uncertain",
		dedupe_key: `${UNATTRIBUTED_EVENT_KEY_PREFIX}${id}`,
		trigger_id: null,
		contact_id: null,
		subject_id: null,
	};
}

function expectUnattributedHold(claim: ClaimObj, ids: readonly string[]): void {
	const result = plan(claim);
	expect(sendsOf(result)).toEqual([]);
	expect(dispositions(result)).toEqual([
		{ kind: "skip", reason: "opt_out_uncertain" },
	]);
	expect(ownerTasksOf(result)).toEqual(ids.map(eventTask));
	/* Decided without the unattributed events: exactly the reference decision. */
	expect(result.decision).toEqual(referenceDecision(claim));
}

function expectSendNoTask(claim: ClaimObj): void {
	const result = plan(claim);
	expect(sendsOf(result)).toHaveLength(1);
	expect(ownerTasksOf(result)).toEqual([]);
}

describe("C3 (ruling 1): the three classes", () => {
	/* Kills U1 (the CLM-15 rows, the no-break space and BOM forms above all) and U2. */
	it.each([
		["this contact's number with a no-break space", "+12025550188 "],
		["this contact's number after a byte-order mark", "﻿+12025550123"],
		["this contact's number as bare digits", "2025550123"],
		[
			"this contact's email with a display name",
			"Pat <pat.example@example.com>",
		],
		["no address at all", undefined],
		["an empty address", ""],
		["an address that is not text", 2025550123],
		["a null address", null],
	] as const)(
		"an opt-out naming ANOTHER contact from %s is unattributed: held with its task, never opted_out",
		(_, address) => {
			const claim = claimFor(TRIGGER);
			claim.facts.events.push(
				stop({
					id: "e1",
					contact_id: OTHER_CONTACT_ID,
					...(address === undefined ? {} : { address }),
				}),
			);
			expectUnattributedHold(claim, ["e1"]);
		},
	);

	it.each([
		[
			"names this contact, from a stranger's raw text",
			{ contact_id: CONTACT_ID, address: STRANGER },
		],
		["names this contact, with no address", { contact_id: CONTACT_ID }],
		[
			"names another contact, from this contact's number with separators",
			{ contact_id: OTHER_CONTACT_ID, address: "+1 (202) 555-0188" },
		],
		[
			"names no contact, from this contact's email in capitals",
			{ address: " PAT.EXAMPLE@EXAMPLE.COM " },
		],
	] as const)(
		"an opt-out that %s is attributed: the engine's opted_out, no task",
		(_, who) => {
			const claim = claimFor(TRIGGER);
			claim.facts.events.push(stop({ id: "e1", ...who }));
			const result = plan(claim);
			expect(dispositions(result)).toEqual([
				{ kind: "skip", reason: "opted_out" },
			]);
			expect(result.decision).toMatchObject({
				outcome: "skip",
				reason: "opted_out",
			});
			expect(ownerTasksOf(result)).toEqual([]);
		},
	);

	it.each([
		["another number, naming no contact", { address: PHONE_C }],
		[
			"another email, naming another contact",
			{ address: EMAIL_OTHER, contact_id: OTHER_CONTACT_ID },
		],
	] as const)(
		"an opt-out from %s is another's: left out, the message goes",
		(_, who) => {
			const claim = claimFor(TRIGGER);
			claim.facts.events.push(stop({ id: "e1", ...who }));
			expectSendNoTask(claim);
		},
	);

	/* Kills U8 (ruling 4: a listed address with no normal form is none of the contact's normal forms). */
	it("an event from the very text of a listed address with no normal form is unattributed", () => {
		const claim = claimFor(TRIGGER);
		claim.facts.contact_addresses.push({
			address: "2025550199",
			channel: "sms",
		});
		claim.facts.events.push(stop({ id: "e1", address: "2025550199" }));
		expectUnattributedHold(claim, ["e1"]);
	});
});

describe("C3 (ruling 2 a): an unattributed event is kept only when opt-out-relevant", () => {
	const LONG = "thanks for the estimate ".repeat(200);
	/* Kills U3 and U2: each of these is kept and holds. */
	it.each([
		["a stop_keyword", event("stop_keyword", AGO, {})],
		["an opt_out", event("opt_out", AGO, {})],
		["the owner's console opt-out", event("owner_console_opt_out", AGO, {})],
		["an inbound STOP", event("inbound_message", AGO, { text: "STOP" })],
		[
			"a reply that may be a STOP",
			event("reply", AGO, { text: "can you stop by friday" }),
		],
		[
			"an inbound contact that may be a STOP",
			event("inbound_contact", AGO, { text: "please cancel it" }),
		],
		[
			"an over-long inbound text",
			event("inbound_message", AGO, { text: LONG }),
		],
	] as const)("%s from a stranger's raw address holds", (_, base) => {
		const claim = claimFor(TRIGGER);
		claim.facts.events.push({ ...base, id: "e1", address: STRANGER });
		expectUnattributedHold(claim, ["e1"]);
	});

	/* Kills U3 and U2: none of these stops, erases, bounces or holds anything. */
	it.each([
		["an ordinary reply", event("reply", AGO, { text: "thanks, see you" })],
		["a reply with no text", event("reply", AGO, {})],
		["a HELP", event("inbound_message", AGO, { text: "HELP" })],
		["an opt_in", event("opt_in", AGO, {})],
		["an erasure", event("contact_deleted", AGO, {})],
		["a bounce", event("invalid_number_or_bounce", AGO, {})],
		["a complaint", event("complaint_open", AGO, {})],
		["a record-state kind", event("appointment_cancelled", AGO, {})],
		[
			"an owner clearing",
			event("owner_cleared_opt_out", AGO, { clears_event_id: "x1" }),
		],
		["a kind no writer is known for", event("delivery_receipt", AGO, {})],
		[
			"a reply whose instant cannot be read",
			event("reply", "whenever", { text: "ok" }),
		],
	] as const)(
		"%s from a stranger's raw address, or with no address, is left out",
		(_, base) => {
			for (const address of [
				{ address: STRANGER },
				{},
				{ address: "Sam <sam@example.org>" },
			]) {
				const claim = claimFor(TRIGGER);
				claim.facts.events.push({ ...base, id: "e1", ...address });
				expectSendNoTask(claim);
				expect(plan(claim).decision).toEqual(
					referenceDecision(claimFor(TRIGGER)),
				);
			}
		},
	);
});

describe("C3 (ruling 2 b): decided without them; a send, a deferral or an approval request becomes the hold", () => {
	const stranger = (id = "e1") => stop({ id, address: STRANGER });

	/* Kills U4 and U10: the deferral and the approval request are held too; nothing is hashed. */
	it.each([
		["a send", () => claimFor(TRIGGER), "send"],
		[
			"a deferral for quiet hours",
			() => atInstant(claimFor(TRIGGER), NIGHT),
			"defer",
		],
		["a tier-4 request for approval", () => claimFor(TIER4), "needs_approval"],
		[
			"an approved tier-4 send",
			() => {
				const c = claimFor(TIER4);
				c.facts.approval = approvalOf(c);
				return c;
			},
			"send",
		],
	] as const)(
		"%s is held, and the hasher is never asked",
		(_, make, outcome) => {
			const claim = make();
			claim.facts.events.push(stranger());
			const spy = spyHasher();
			const result = planOf(planClaim, claim, spy.deps);
			expect(result.decision).toMatchObject({ outcome });
			expect(dispositions(result)).toEqual([
				{ kind: "skip", reason: "opt_out_uncertain" },
			]);
			expect(ownerTasksOf(result)).toEqual([eventTask("e1")]);
			expect(spy.calls).toEqual([]);
		},
	);

	/* Kills U5: a refusal without them is the plan, exactly, with no task added. */
	it.each([
		[
			"the switch is off",
			(c: ClaimObj) => {
				c.facts.switches = {};
			},
		],
		[
			"there is no consent",
			(c: ClaimObj) => {
				c.facts.consents = [];
			},
		],
		[
			"the contact opted out (attributed)",
			(c: ClaimObj) => {
				c.facts.events.push(stop({ address: c.row.address }));
			},
		],
		[
			"the retry limit is reached",
			(c: ClaimObj) => {
				c.row.attempts = 3;
			},
		],
	] as const)("when %s the refusal stands unchanged", (_, change) => {
		const without = claimFor(TRIGGER);
		change(without);
		const withIt = claimFor(TRIGGER);
		change(withIt);
		withIt.facts.events.push(stranger());
		expect(plan(withIt)).toEqual(plan(without));
	});

	/* Kills U6: one task per event, keyed by the event, naming no contact, subject or trigger. */
	it("three events are three tasks; two events under one id are one", () => {
		const claim = claimFor(TRIGGER);
		claim.facts.events.push(
			stranger("e1"),
			stranger("e2"),
			stranger("e3"),
			stranger("e3"),
		);
		expectUnattributedHold(claim, ["e1", "e2", "e3"]);
	});

	it("a thousand claims of two triggers and a thousand subjects make one task for one event", () => {
		const keys = new Set<string>();
		for (let i = 0; i < 1000; i++) {
			const claim = claimFor(i % 2 === 0 ? TRIGGER : "estimate_day_2_5_10");
			at(claim.facts.candidate, "subject").id = `subject-${i}`;
			claim.row.idempotency_key = keyOfCandidate(
				claim.row.trigger_id,
				claim.facts.candidate,
			);
			claim.facts.history = [ownHistoryRow(claim)];
			claim.facts.events.push(stranger("e1"));
			for (const task of ownerTasksOf(plan(claim))) keys.add(task.dedupe_key);
		}
		expect([...keys]).toEqual([`${UNATTRIBUTED_EVENT_KEY_PREFIX}e1`]);
	});

	it("an event whose id is not a safe id is keyed by the row (C8)", () => {
		for (const id of ["e 1", "12025550199", undefined]) {
			const claim = claimFor(TRIGGER);
			claim.facts.events.push(
				stop({ address: STRANGER, ...(id === undefined ? {} : { id }) }),
			);
			const result = plan(claim);
			expect(dispositions(result)).toEqual([
				{ kind: "skip", reason: "opt_out_uncertain" },
			]);
			expect(ownerTasksOf(result)).toEqual([
				expect.objectContaining({
					reason: "opt_out_unattributed",
					urgency: "normal",
					dedupe_key: `claim:${TRIGGER}:subject:${SUBJECT_ID}:opt_out_unattributed`,
				}),
			]);
		}
	});
});
