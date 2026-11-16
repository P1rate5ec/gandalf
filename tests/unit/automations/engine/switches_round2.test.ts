import { describe, expect, it } from "vitest";
import {
	consentBasisOf,
	isOwnerAlert,
} from "../../../../src/domain/automations/engine/switches.js";
import { distinctTriggers, isOutbound } from "./fixtures.js";

/*
 * switches.ts, second round (coordinator's ruling S7 of 2026-11-16, after the security
 * review; switches.test.ts states the rest). The registry cannot be injected into the
 * engine, so the rule is pinned through two exported pure helpers:
 *   consentBasisOf(bases: unknown): ConsentBasis | null
 *     the basis a trigger is held to, from its owning functions' consent bases: null
 *     (the trigger never runs) when the list is not a non-empty array of known bases, or
 *     when owner_internal is mixed with any customer basis; "owner_internal" when every
 *     owner is owner_internal; otherwise the strictest customer basis, in the order
 *     marketing > service_message > transactional_reply > inbound_call.
 *   isOwnerAlert(trigger_id: unknown): boolean
 *     true only for the registry's "owner_alert", identified by its id AND its basis
 *     owner_internal; false for anything else (the emergency screen shares the basis).
 * triggerRuns fails closed (does not run) for a trigger whose consentBasisOf is null.
 */

describe("switches, round 2: a trigger's basis never mixes the owner's with a customer's (ruling S7)", () => {
	it("S7: owner_internal mixed with any customer basis is refused, in any order", () => {
		for (const customer of [
			"marketing",
			"service_message",
			"transactional_reply",
			"inbound_call",
		]) {
			expect(consentBasisOf(["owner_internal", customer]), customer).toBeNull();
			expect(consentBasisOf([customer, "owner_internal"]), customer).toBeNull();
			expect(
				consentBasisOf([customer, customer, "owner_internal"]),
				customer,
			).toBeNull();
		}
		expect(consentBasisOf(["owner_internal"])).toBe("owner_internal");
		expect(consentBasisOf(["owner_internal", "owner_internal"])).toBe(
			"owner_internal",
		);
	});

	it("S7: customer bases resolve to the strictest; anything unreadable is refused", () => {
		expect(consentBasisOf(["service_message", "marketing"])).toBe("marketing");
		expect(consentBasisOf(["transactional_reply", "service_message"])).toBe(
			"service_message",
		);
		expect(consentBasisOf(["inbound_call", "transactional_reply"])).toBe(
			"transactional_reply",
		);
		expect(consentBasisOf(["inbound_call"])).toBe("inbound_call");
		for (const bases of [
			[],
			null,
			undefined,
			"marketing",
			["Marketing"],
			["marketing", 5],
			["marketing", "unknown"],
			["__proto__"],
		])
			expect(consentBasisOf(bases), JSON.stringify(bases)).toBeNull();
	});

	it("S7: every trigger of the registry has a basis; only the owner alert is the owner alert", () => {
		let alerts = 0;
		for (const [id, { owners, trigger }] of distinctTriggers()) {
			const basis = consentBasisOf(owners.map((f) => f.consent.basis));
			expect(basis, id).not.toBeNull();
			if (isOwnerAlert(id)) {
				alerts++;
				expect(id).toBe("owner_alert");
				expect(basis).toBe("owner_internal");
				expect(isOutbound(trigger)).toBe(true);
			}
		}
		expect(alerts).toBe(1);
		for (const id of [
			"emergency_screen",
			"missed_call",
			"OWNER_ALERT",
			"owner_alert ",
			"__proto__",
			"constructor",
			null,
			5,
			["owner_alert"],
		])
			expect(isOwnerAlert(id), String(id)).toBe(false);
	});
});
