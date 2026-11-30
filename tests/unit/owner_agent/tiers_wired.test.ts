// FROZEN (plan 2026-11-30 owner phone app, Task 7; security review MAJOR-1 and MAJOR-2; D-146 rule 1).
// RED written by the test author; implementers may not edit this file. The tier follows the act,
// not the tool: a per-act ask the act judge raises for spend, send, delete or permission (or, once
// D-134 lands, for typed private text) is tier 2 whatever tool asked; a verdict the table does not
// know is tier 2 (fail closed). admit_skill and extend_specialist change the agent's own reach (a
// permission change): tier 2.
// AMENDED by the test author for fix round 2 (D-147 rule 1, binding, amends D-146): `terminal` and
// `unknown` are tier 2 too (they used to keep the tool's own tier). `routine` keeps the tool's.
//
// Interface assumed (pure, in the one tier table, src/domain/owner_agent/approval_tiers.ts):
//   tierForAsk(action: string, verdict: string): ApprovalTier
// the tier of an exact per-act ask that `action` raised with the judge's `verdict` (the `<why>` of
// `ask_<why>`); never lower than tierFor(action).
import { describe, expect, test } from "vitest";
import * as tiers from "../../../src/domain/owner_agent/approval_tiers.js";
import { CONTROL_ACTION } from "../../../src/tools/owner/computer_grants.js";

type TierForAsk = (action: string, verdict: string) => number;
const tierForAsk = (action: string, verdict: string): number => {
	const fn = (tiers as unknown as { tierForAsk?: TierForAsk }).tierForAsk;
	if (typeof fn !== "function")
		throw new Error("approval_tiers.ts exports no tierForAsk(action, verdict)");
	return fn(action, verdict);
};

describe("D-146 rule 1: the agent's own reach is a permission change", () => {
	test("admit_skill and extend_specialist are tier 2", () => {
		expect(tiers.tierFor("admit_skill")).toBe(2);
		expect(tiers.tierFor("extend_specialist")).toBe(2);
	});

	test("ordinary acts keep their tier: computer_act, browser_open and run_command by name are still tier 1", () => {
		// The tool name alone stays tier 1; what raises it is the act (below, and the wired tests).
		for (const action of ["computer_act", "browser_open", "run_command"])
			expect(tiers.tierFor(action), action).toBe(1);
	});
});

describe("D-146 rule 1: an exact per-act ask is tiered by the judge's verdict", () => {
	test.each(["spend", "send", "delete", "permission"])(
		"a computer_act or browser_open ask the judge rates %s is tier 2",
		(verdict) => {
			expect(tierForAsk("computer_act", verdict)).toBe(2);
			expect(tierForAsk("browser_open", verdict)).toBe(2);
		},
	);

	test("typed text from the owner's private data (the D-134 `private` verdict) is tier 2", () => {
		expect(tierForAsk("computer_act", "private")).toBe(2);
		expect(tierForAsk("browser_open", "private")).toBe(2);
	});

	test("D-147 rule 1: terminal and unknown are tier 2 (amended: they kept the tool's tier before)", () => {
		for (const verdict of ["terminal", "unknown"]) {
			expect(tierForAsk("computer_act", verdict), verdict).toBe(2);
			expect(tierForAsk("browser_open", verdict), verdict).toBe(2);
			expect(tierForAsk("run_command", verdict), verdict).toBe(2);
		}
	});

	test("routine keeps the tool's own tier (control)", () => {
		expect(tierForAsk("computer_act", "routine")).toBe(1);
		expect(tierForAsk("browser_open", "routine")).toBe(1);
	});

	test("a verdict the table does not know is tier 2 (fail closed)", () => {
		for (const verdict of [
			"",
			"routine ",
			"SPEND",
			"__proto__",
			"constructor",
			"something_new",
		])
			expect(tierForAsk("computer_act", verdict), JSON.stringify(verdict)).toBe(
				2,
			);
	});

	test("never lower than the table says for the action", () => {
		expect(tierForAsk(CONTROL_ACTION, "unknown")).toBe(2);
		expect(tierForAsk("payment", "terminal")).toBe(2);
		expect(tierForAsk("change_tiers", "spend")).toBe(3);
		expect(tierForAsk("not_a_listed_kind", "unknown")).toBe(2);
	});
});
