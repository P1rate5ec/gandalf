import { describe, expect, it } from "vitest";
import { planClaim } from "../../../../src/domain/automations/engine/claim.js";
import { UNATTRIBUTED_EVENT_KEY_PREFIX } from "../../../../src/domain/automations/engine/claim_contract.js";
import {
	type ClaimObj,
	claimFor,
	dispositions,
	OWNER_ALERT,
	ownerTasksOf,
	planOf,
	referenceDecision,
	sendsOf,
} from "../../../support/claim_world.js";
import { addMs, CONTACT_ID, event, hours, minutes, NOW } from "./fixtures.js";

/*
 * Review round 3 (the last round), ruling 2 (c) and (d) of 2026-11-21 (finding CLM-16):
 * contract C3 as amended again; the classes and the hold are in claim_final_scope.test.ts.
 *
 * (c) An owner_cleared_opt_out naming an unattributed event by id lifts it, whatever its
 *     kind; nothing else does. Because the event never reaches the engine, lifting it
 *     voids no consent: the contact's consent from before the stranger's STOP stands.
 * (d) The owner alert is never held by any of this.
 *
 * Wrong implementations these cases kill:
 *   U2 the event handed to the engine once cleared (the engine's consentVoidUntil voids the
 *      contact's consent from before it: no_consent; and a definite STOP is never lifted
 *      by the engine's clearing, which lifts only uncertain ones);
 *   U7 lifted by an opt-in (the stranger's raw text, its E.164 form, this contact's), by a
 *      clearing naming another id or by address alone; or a clearing that must carry the
 *      event's address, or that lifts only an uncertain STOP;
 *   U9 the owner alert held, or told, by a stranger's event.
 */

const TRIGGER = "missed_call";
const AGO = addMs(NOW, -hours(1));
const LATER = addMs(NOW, -minutes(30));
/** A stranger's number in a form with no normal form (bare national digits). */
const STRANGER = "2025550166";

const plan = (claim: ClaimObj) => planOf(planClaim, claim);

function expectSendNoTask(claim: ClaimObj): void {
	const result = plan(claim);
	expect(sendsOf(result)).toHaveLength(1);
	expect(ownerTasksOf(result)).toEqual([]);
	expect(result.decision).toMatchObject({ outcome: "send" });
}

describe("C3 (ruling 2 c): only the owner's clearing by id lifts it, and it voids no consent", () => {
	const KINDS = [
		["stop_keyword", {}],
		["opt_out", {}],
		["owner_console_opt_out", {}],
		["inbound_message", { text: "STOP" }],
		["reply", { text: "can you stop by friday" }],
		["inbound_contact", { text: "x".repeat(5000) }],
	] as const;

	/*
	 * Kills U7 and U2: whatever its kind (a definite STOP too); the claim's consent is the
	 * fixture's, recorded on 2026-01-10, long before the stranger's STOP.
	 */
	it.each(KINDS)(
		"a %s cleared by id, with or without an address, is lifted",
		(kind, extra) => {
			for (const clearing of [{}, { address: STRANGER }]) {
				const claim = claimFor(TRIGGER);
				claim.facts.events.push(
					event(kind, AGO, { id: "e1", address: STRANGER, ...extra }),
					event("owner_cleared_opt_out", LATER, {
						clears_event_id: "e1",
						...clearing,
					}),
				);
				expectSendNoTask(claim);
				expect(plan(claim).decision).toEqual(referenceDecision(claim));
			}
		},
	);

	it.each([
		[
			"an opt_in from the same raw text",
			event("opt_in", LATER, { address: STRANGER }),
		],
		[
			"an opt_in from its E.164 form",
			event("opt_in", LATER, { address: "+12025550166" }),
		],
		[
			"an opt_in naming this contact",
			event("opt_in", LATER, { contact_id: CONTACT_ID }),
		],
		[
			"a clearing naming another id",
			event("owner_cleared_opt_out", LATER, {
				clears_event_id: "e2",
				address: STRANGER,
			}),
		],
		[
			"a clearing by address alone",
			event("owner_cleared_opt_out", LATER, { address: STRANGER }),
		],
	] as const)("%s does not lift it", (_, lifting) => {
		const claim = claimFor(TRIGGER);
		claim.facts.events.push(
			event("stop_keyword", AGO, { id: "e1", address: STRANGER }),
			lifting,
		);
		const result = plan(claim);
		expect(sendsOf(result)).toEqual([]);
		expect(dispositions(result)).toEqual([
			{ kind: "skip", reason: "opt_out_uncertain" },
		]);
		expect(ownerTasksOf(result).map((t) => t.dedupe_key)).toEqual([
			`${UNATTRIBUTED_EVENT_KEY_PREFIX}e1`,
		]);
	});

	it("of two stranger events, clearing one leaves the other holding, with its task alone", () => {
		const claim = claimFor(TRIGGER);
		claim.facts.events.push(
			event("stop_keyword", AGO, { id: "e1", address: STRANGER }),
			event("opt_out", AGO, { id: "e2", address: "Sam <sam@example.org>" }),
			event("owner_cleared_opt_out", LATER, { clears_event_id: "e1" }),
		);
		const result = plan(claim);
		expect(dispositions(result)).toEqual([
			{ kind: "skip", reason: "opt_out_uncertain" },
		]);
		expect(ownerTasksOf(result).map((t) => t.dedupe_key)).toEqual([
			`${UNATTRIBUTED_EVENT_KEY_PREFIX}e2`,
		]);
	});
});

describe("C3 (ruling 2 d): the owner alert is never held by an unattributed event", () => {
	/* Kills U9. */
	it("a stranger's STOP, opt-out and over-long text leave the alert a send with no task", () => {
		const claim = claimFor(OWNER_ALERT);
		claim.facts.events.push(
			event("stop_keyword", AGO, { id: "e1", address: STRANGER }),
			event("opt_out", AGO, { id: "e2" }),
			event("inbound_message", AGO, { id: "e3", text: "x".repeat(5000) }),
		);
		expectSendNoTask(claim);
	});
});
