import { describe, expect, it } from "vitest";
import {
	AUTOMATION_FUNCTIONS,
	type AutomationFunction,
} from "../../../src/domain/automations/index.js";

/*
 * Ruling N6 (coordinator, 2026-11-16, after the second security pass): the engine refuses
 * to load a registry in which one trigger's owning functions mix the owner's internal
 * basis with a customer basis. The registry is code, so this checks the registry itself:
 *   - no trigger id is owned by functions whose consent bases mix "owner_internal" with
 *     any other basis;
 *   - the owner alert's trigger ("owner_alert") exists, is outbound (its owner_approval
 *     is not "inbound_tool_tiers_apply") and every function owning it has the basis
 *     "owner_internal".
 */

function ownersByTrigger(): Map<string, AutomationFunction[]> {
	const owners = new Map<string, AutomationFunction[]>();
	for (const fn of AUTOMATION_FUNCTIONS)
		for (const trigger of fn.triggers) {
			const list = owners.get(trigger.id) ?? [];
			if (!list.includes(fn)) list.push(fn);
			owners.set(trigger.id, list);
		}
	return owners;
}

describe("registry, round 3: trigger owners never mix the owner's basis with a customer's (ruling N6)", () => {
	it("N6: no trigger's owning functions mix the owner-internal basis with any customer basis", () => {
		const owners = ownersByTrigger();
		expect(owners.size).toBeGreaterThan(0);
		for (const [id, fns] of owners) {
			const bases = new Set(fns.map((f) => f.consent.basis));
			if (bases.has("owner_internal"))
				expect(
					[...bases],
					`${id}: ${fns.map((f) => `${f.number}=${f.consent.basis}`).join(", ")}`,
				).toEqual(["owner_internal"]);
		}
	});

	it("N6: the owner alert's trigger exists, is outbound and is owned only by functions on the owner-internal basis", () => {
		const fns = ownersByTrigger().get("owner_alert") ?? [];
		expect(fns.length).toBeGreaterThan(0);
		for (const fn of fns) {
			expect(fn.consent.basis, `function ${fn.number}`).toBe("owner_internal");
			const trigger = fn.triggers.find((t) => t.id === "owner_alert");
			expect(trigger?.owner_approval, `function ${fn.number}`).not.toBe(
				"inbound_tool_tiers_apply",
			);
		}
	});
});
