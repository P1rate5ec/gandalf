// Task 4, bare-numbers ruling, narrowed by the fix-round-1 amendment F1 (task-4-brief.md,
// "Task 4 amendment after review"): in guardReadBackFragments a violation does not block
// only when ALL hold: kind "money", raw only digits, no amount_cents, and those digits are
// the fragment's first token (a leading street number). Everything else blocks, raw or
// spoken; `violation_kinds` and the read_back_blocked audit list only blocking kinds.
// Sibling of read_back_guard.test.ts (kept under 400 lines). Guard outputs quoted below
// were observed with an empty ledger in the task-4 scratchpad probe8.ts and ref_f1f2.ts.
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

/** Kinds per audit row, sorted: the order inside violation_kinds is not specified. */
function sorted(rows: string[][]): string[][] {
	return rows.map((kinds) => [...kinds].sort());
}

describe("bare numbers in read-back fragments (K-02 ruling)", () => {
	test.each([
		// probe8: money raw "500 dollars", amount_cents 50000
		["12 Maple Road, 500 dollars", ["money"]],
		// probe8: money raw "$500", amount_cents 50000. "$" also fails the F2 shape; a shape
		// block still runs the guard and the kinds are the union (coordinator ruling 4).
		["12 Maple Road $500", ["fragment_shape", "money"]],
	])(
		"a currency-marked amount in an address is still refused: %s",
		async (address, expected) => {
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
			expect(sorted(await blockedKinds(h))).toEqual([expected]);
		},
	);

	// F1 (review Important 1): the guard reports each of these as money with a bare-digit
	// raw; all but the leading "300 each" carry amount_cents (ref_f1f2.ts). "Road." also
	// fails the F2 shape, so that row's kinds are the union (coordinator ruling 4).
	test.each([
		["12 Maple Road, the price is 300", ["money"]],
		["12 Maple Road, 300 each", ["money"]],
		["12 Maple Road, total 500", ["money"]],
		["12 Maple Road, deposit 500", ["money"]],
		["12 Maple Road, it costs 500", ["money"]],
		["12 Maple Road, deal agreed at 300", ["money"]],
		["12 Maple Road, sale price 300", ["money"]],
		["12 Maple Road. Total 300.", ["fragment_shape", "money"]],
		["300 each Maple Road", ["money"]],
	])(
		"a number the guard reads as a price is refused in an address: %s",
		async (address, kinds) => {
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
			expect(sorted(await blockedKinds(h))).toEqual([kinds]);
		},
	);

	// Speak is today's buildCallerDetailsReadBack output (formatAddressForSpeech spells
	// runs of four or more digits). Guard, empty ledger (ref_f1f2.ts): "300 Main Street"
	// money raw "300" (leading, no amount_cents: exempt); "Unit 4, 500 Bay Street" and
	// "7421 Yonge Street, Suite 300" no violation, raw or spoken.
	test.each([
		["300 Main Street", "300 Main Street"],
		["Unit 4, 500 Bay Street", "Unit 4, 500 Bay Street"],
		["7421 Yonge Street, Suite 300", "7 4 2 1 Yonge Street, Suite 300"],
	])(
		"an ordinary address with a street number is read back: %s",
		async (address, spoken) => {
			h = await CallHarness.open();
			const r = await h.tool("save_caller_details", {
				full_name: "Ann Lee",
				address,
			});
			expect(r.status).toBe("needs_confirmation");
			expect(r.speak).toBe(
				`I have your name as Ann Lee. Your address is ${spoken}. Is that right?`,
			);
			expect(await h.auditActions()).not.toContain("read_back_blocked");
		},
	);

	test("a leading street number is read back but the same number read as a price is not", async () => {
		h = await CallHarness.open();
		const street = await h.tool("save_caller_details", {
			full_name: "Ann Lee",
			address: "300 Main Street",
		});
		expect(street.status).toBe("needs_confirmation");
		const price = await h.tool("save_caller_details", {
			full_name: "Ann Lee",
			address: "300 each Maple Road",
		});
		expect(price).toMatchObject({
			status: "needs_correction",
			code: "unsafe_read_back",
			data: { fields: ["address"] },
		});
	});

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
