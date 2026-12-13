import { describe, expect, it } from "vitest";
import { AUTOMATION_FUNCTIONS } from "../../../src/domain/automations/index.js";
import {
	SHOWN_NAMES,
	shownName,
} from "../../../src/domain/automations/shown_names.js";

// The pages name the 30 functions in a contractor's words; the registry keeps the plan's.
describe("the names the pages show for the 30 functions", () => {
	it("speak of no patients, members, classes, trials, cases, clients or birthdays", () => {
		for (const fn of AUTOMATION_FUNCTIONS)
			expect(shownName(fn), `function ${fn.number}`).not.toMatch(
				/\b(patients?|members?|class(es)?|trial|case|clients?|birthday)\b/i,
			);
	});

	it("rename only functions that exist, and keep every other plan name", () => {
		const numbers = new Set(AUTOMATION_FUNCTIONS.map((f) => f.number));
		for (const n of Object.keys(SHOWN_NAMES))
			expect(numbers.has(Number(n))).toBe(true);
		const missed = AUTOMATION_FUNCTIONS.find((f) => f.number === 1);
		expect(missed && shownName(missed)).toBe("Missed call text-back");
	});

	it("give each function a name no other function shows", () => {
		const names = AUTOMATION_FUNCTIONS.map(shownName);
		expect(new Set(names).size).toBe(names.length);
	});
});
