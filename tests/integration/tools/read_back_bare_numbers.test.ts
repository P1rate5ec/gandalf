// Task 4, bare-numbers ruling (coordinator): in guardReadBackFragments a `money`
// violation whose raw is only digits (/^\d+$/, e.g. a street number) does not block a
// fragment; every other violation still blocks, raw or spoken. `violation_kinds` and the
// read_back_blocked audit list only blocking kinds. Sibling of read_back_guard.test.ts
// (kept under 400 lines). Guard outputs quoted below were observed with an empty ledger
// in the task-4 scratchpad probe8.ts.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { auditEvents } from "../../../src/db/schema.js";
import { CallHarness } from "./harness.js";

let h: CallHarness;
afterEach(async () => {
	await h.deps.close();
});

async function blockedKinds(harness: CallHarness): Promise<string[][]> {
	const rows = await harness.deps.db
		.select({ action: auditEvents.action, data: auditEvents.data })
		.from(auditEvents)
		.where(eq(auditEvents.callId, harness.callId));
	return rows
		.filter((r) => r.action === "read_back_blocked")
		.map((r) => (r.data as { violation_kinds: string[] }).violation_kinds);
}

describe("bare numbers in read-back fragments (K-02 ruling)", () => {
	test.each([
		// probe8: money raw "$500", amount_cents 50000
		"12 Maple Road $500",
		// probe8: money raw "500 dollars", amount_cents 50000
		"12 Maple Road, 500 dollars",
	])(
		"a currency-marked amount in an address is still refused: %s",
		async (address) => {
			h = await CallHarness.open();
			const r = await h.tool("save_caller_details", {
				full_name: "Ann Lee",
				address,
			});
			expect(r).toMatchObject({
				status: "needs_correction",
				code: "unsafe_read_back",
				data: { fields: ["address"] },
			});
			expect(r.speak).toBeUndefined();
			expect(await h.actionCount()).toBe(0);
			expect(await blockedKinds(h)).toEqual([["money"]]);
		},
	);

	test("a bare number does not hide another claim", async () => {
		// probe8: [money raw "500", commercial_term raw "no charge"]; only the second blocks.
		h = await CallHarness.open();
		const r = await h.tool("save_caller_details", {
			full_name: "Ann Lee",
			address: "500 Main Street at no charge",
		});
		expect(r).toMatchObject({
			status: "needs_correction",
			code: "unsafe_read_back",
			data: { fields: ["address"] },
		});
		expect(r.speak).toBeUndefined();
		expect(await h.actionCount()).toBe(0);
		expect(await blockedKinds(h)).toEqual([["commercial_term"]]);
	});

	test.each([
		// probe8: percent raw "50 percent", bps 5000
		"12 Maple Road, 50 percent off",
		// probe8: percent raw "half price", bps 5000
		"12 Maple Road, half price",
	])("a discount phrase in an address is refused: %s", async (address) => {
		// "12 Maple Road, 500 off" is deliberately absent: the guard reports nothing for it
		// (raw and spoken {"ok":true}), so it would be read back. Reported, not tested.
		h = await CallHarness.open();
		const r = await h.tool("save_caller_details", {
			full_name: "Ann Lee",
			address,
		});
		expect(r).toMatchObject({
			status: "needs_correction",
			code: "unsafe_read_back",
			data: { fields: ["address"] },
		});
		expect(r.speak).toBeUndefined();
		expect(await h.actionCount()).toBe(0);
		expect(await blockedKinds(h)).toEqual([["percent"]]);
	});

	test("an email with digits in the local part is read back", async () => {
		// probe8: raw "bo.500@example.com" {"ok":true}; spoken "b o dot 5 0 0 at example
		// dot com" {"ok":true}. Guarded today without a violation; pinned so the ruling's
		// digit handling never starts refusing it.
		h = await CallHarness.open();
		const r = await h.tool("save_caller_details", {
			full_name: "Bo Chen",
			email: "bo.500@example.com",
		});
		expect(r.status).toBe("needs_confirmation");
		expect(r.speak).toBe(
			"I have your name as Bo Chen. Your email is b o dot 5 0 0 at example dot com. Is that right?",
		);
		expect(await h.auditActions()).not.toContain("read_back_blocked");
	});
});
