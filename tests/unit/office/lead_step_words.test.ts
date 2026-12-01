import { expect, test } from "vitest";
import { allowedNextLeadStatuses } from "../../../src/domain/lead/machines.js";
import {
	LEAD_STATUSES,
	type LeadStatus,
} from "../../../src/domain/shared/enums.js";
import { stepsFor } from "../../../src/services/office/lead_steps.js";

/*
 * F-03a, Task 5: one button per single step the machine allows the owner. "Quoted" is not a
 * button: only a sent estimate makes a lead quoted (Q5).
 */

const EXPECTED: Record<LeadStatus, string[]> = {
	new: ["contacted", "qualified", "lost"],
	contacted: ["qualified", "lost"],
	qualified: ["estimate_scheduled", "lost"],
	estimate_scheduled: ["qualified", "lost"],
	quoted: ["qualified", "won", "lost"],
	won: [],
	lost: ["new"],
};

const LABELS: Record<string, string> = {
	contacted: "Contacted",
	qualified: "Qualified",
	estimate_scheduled: "Estimate visit booked",
	won: "Won",
	lost: "Lost",
	new: "Reopen",
};

test.each(Object.entries(EXPECTED))("%s offers exactly %j", (from, to) => {
	const steps = stepsFor(from as LeadStatus);
	expect(steps.map((s) => s.to).sort()).toEqual([...to].sort());
	for (const step of steps) {
		expect(step.label).toBe(LABELS[step.to]);
		expect(step.to).not.toBe("quoted");
	}
});

test("the offered steps are the machine's own for the owner, less quoted", () => {
	for (const from of LEAD_STATUSES)
		expect(
			stepsFor(from)
				.map((s) => s.to)
				.sort(),
			from,
		).toEqual(
			allowedNextLeadStatuses(from, "owner")
				.filter((to) => to !== "quoted")
				.sort(),
		);
});
