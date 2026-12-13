import { describe, expect, test } from "vitest";
import { specialistSystem } from "../../../src/owner/prompts.js";

describe("a drafting specialist is told how the owner writes (D-155)", () => {
	const input = { name: "writer", purpose: "drafts", instructions: "write" };
	const now = new Date("2026-12-13T12:00:00Z");

	test("the guidance comes before the rules, and is left out when there is none", () => {
		const style = "How the owner writes to customers. Match it.";
		const told = specialistSystem(input, [], now, "UTC", style);
		expect(told).toContain(style);
		expect(told.indexOf(style)).toBeLessThan(
			told.indexOf("Rules that always hold"),
		);
		expect(specialistSystem(input, [], now, "UTC")).not.toContain(
			"How the owner writes",
		);
	});
});
