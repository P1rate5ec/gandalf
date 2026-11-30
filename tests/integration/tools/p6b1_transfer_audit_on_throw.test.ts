// P6b-1 fix round 1, nit. Before bf972a3, transfer_to_human wrote its `transfer_requested` audit
// row first and then decided; bf972a3 decides inside the transaction that writes the row, so when
// the decision throws (here: the after-hours check's call lookup fails) the transaction rolls back
// and the caller's request for a person leaves no trace. Pinned: the request still leaves a
// `transfer_requested` audit row for the call, as before bf972a3. Fictional data: 555-01xx numbers.
import { afterEach, describe, expect, test, vi } from "vitest";
import { CallHarness } from "./harness.js";

/**
 * Armed, the first call lookup (the registry binding the call, H-1) passes and every later one
 * fails: the lookup the transfer decision makes (is the call urgent?) is the one that throws.
 */
const lookup = vi.hoisted(() => ({ fail: false, seen: 0 }));

vi.mock("../../../src/services/calls.js", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../../src/services/calls.js")>();
	return {
		...actual,
		getCall: async (...args: Parameters<typeof actual.getCall>) => {
			if (lookup.fail && ++lookup.seen > 1)
				throw new Error("call lookup failed");
			return actual.getCall(...args);
		},
	};
});

const TARGET = "+14165550199";
const MONDAY = { weekly: [{ day: 1, open: "08:00", close: "17:00" }] };
/** Monday 22:00 in Toronto: closed, so the decision looks the call up (is it urgent?). */
const CLOSED = new Date("2030-01-08T03:00:00Z");

let h: CallHarness | undefined;
afterEach(async () => {
	lookup.fail = false;
	lookup.seen = 0;
	await h?.deps.close();
	h = undefined;
});

describe("transfer_to_human whose decision throws", () => {
	test("the call lookup fails while deciding: the request still leaves a transfer_requested audit row", async () => {
		h = await CallHarness.open({
			config: {
				locale: { timezone: "America/Toronto" },
				handoff: { transfer_target_e164: TARGET },
				hours: MONDAY,
			},
		});
		h.deps.clock.set(CLOSED);
		lookup.fail = true;
		const result = await h.tool("transfer_to_human", {
			reason: "caller_request",
		});
		lookup.fail = false;
		// Setup check: the decision's own lookup ran and failed (the binding lookup passed).
		expect(lookup.seen, "the decision looked the call up").toBeGreaterThan(1);
		// Whatever the tool answers, it never hands the carrier a transfer on a failed decision.
		expect((result.effects ?? []).map((e) => e.type)).not.toContain("transfer");

		expect(await h.auditActions()).toContain("transfer_requested");
	});
});
