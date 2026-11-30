// FROZEN (plan 2026-11-30 owner phone app, Task 6; RED written by the test author). Implementers
// may not edit this file. The one table of approval tiers (D-142, spec D5): 0 auto, 1 spoken yes,
// 2 Face ID signature from the paired phone, 3 at the Mac only. The tier-2 floor is money, sending
// to a customer, bulk delete, credentials, Mac control on, and typing private-field text; changing
// tiers is tier 3; an action the table does not know is tier 2. Pure module, node built-ins only.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { tierFor } from "../../../src/domain/owner_agent/approval_tiers.js";
import { CONTROL_ACTION } from "../../../src/tools/owner/computer_grants.js";

describe("tierFor", () => {
	test("the plan's tier-2 floor", () => {
		for (const action of [
			"send_estimate",
			"payment",
			"delete_contacts",
			"computer_control_on",
			"type_private_text",
		])
			expect(tierFor(action), action).toBe(2);
	});

	test("changing tiers is tier 3", () => {
		expect(tierFor("change_tiers")).toBe(3);
	});

	test("an action the table does not know is tier 2", () => {
		for (const action of [
			"something_new",
			"",
			"PAYMENT",
			"payment ",
			"__proto__",
			"constructor",
			"toString",
			"hasOwnProperty",
		])
			expect(tierFor(action), JSON.stringify(action)).toBe(2);
	});

	test("today's tools on the floor stay at tier 2 although a spoken yes approved them before (D-134 gap 2)", () => {
		// Sending to a customer, money back, and turning Mac control on.
		for (const action of [
			"estimate_send",
			"change_order_send",
			"payment_take_back",
			CONTROL_ACTION,
		])
			expect(tierFor(action), action).toBe(2);
	});

	test("every answer is one of 0, 1, 2, 3", () => {
		for (const action of ["payment", "change_tiers", "x", "estimate_send"])
			expect([0, 1, 2, 3]).toContain(tierFor(action));
	});
});

describe("the module", () => {
	test("is pure: it imports only node built-ins and the domain, and reads no environment", () => {
		const source = readFileSync(
			join(
				import.meta.dirname,
				"../../../src/domain/owner_agent/approval_tiers.ts",
			),
			"utf8",
		);
		for (const m of source.matchAll(/from\s+["']([^"']+)["']/g)) {
			expect(m[1], m[1]).toMatch(/^(node:|\.\/|\.\.\/[a-z_]+\/[a-z_]+\.js$)/);
			expect(m[1], m[1]).not.toMatch(/tools|services|owner\/|adapters|db\//);
		}
		expect(source).not.toMatch(/process\.env|readFileSync|fetch\(/);
	});
});
