/**
 * Model edge, fix round 2: the re-reviewer's history probes (review_probe_history_r2.test.ts),
 * which pass at 3a83231, adopted as regression tests for MR-11: the provider's raw content does
 * not outlive the turn that produced it.
 */
import { describe, expect, it } from "vitest";
import { History } from "../../../src/receptionist/history.js";

const pc = {
	provider: "anthropic",
	data: { prefix: "p", blocks: [] },
} as never;

describe("MR-11 regression: provider content ends with its turn", () => {
	it("closeTurn drops provider_content from every assistant message of that turn only", () => {
		const h = new History();
		h.addCaller("Hi");
		h.addAssistant(
			"t1",
			"",
			[{ id: "a", name: "get_business_info", arguments: {} }],
			pc,
		);
		h.addTool("a", "get_business_info", "{}", false, {
			turn_id: "t1",
			text: "We open at nine.",
		});
		h.addAssistant("t1", "Anything else?", [], pc);
		h.addCaller("Yes");
		h.addAssistant("t2", "Sure.", [], pc);
		h.closeTurn("t1");
		const withContent = h
			.snapshot()
			.filter(
				(m) => m.role === "assistant" && m.provider_content !== undefined,
			);
		expect(withContent).toHaveLength(1);
		expect(withContent[0]).toMatchObject({ text: "Sure." });
	});

	it("rewriteTurn drops it too", () => {
		const h = new History();
		h.addCaller("Hi");
		h.addAssistant("t1", "We open at nine tomorrow.", [], pc);
		h.rewriteTurn("t1", "We open", true);
		expect(JSON.stringify(h.snapshot())).not.toContain("provider_content");
	});
});
