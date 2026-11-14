// Shared by the task 13 inline-fixture proofs (nothing_left_hanging*.test.ts): the owner-task
// texts and a runner for a fixture built in code (the scenario count stays 65).
import { parseFixture } from "../../../src/simulator/fixture_schema.js";
import { runFixture } from "../../../src/simulator/runner.js";

export const FOLLOW_UP_TITLE = "Caller did not finish confirming a request";
export const REVIEW_TITLE = "Review unconfirmed caller details";
export const NOT_SAVED_TITLE = "Caller gave details that were not saved";
/** Addition D's pinned body (see tests/integration/services/close_unfinished_support.ts). */
export const PARTIAL_BODY =
	"The call ended before the caller confirmed the details read back. Some of them were not stored, so that details already on record are not overwritten; the call record has them. Confirm them with the caller.";

export async function run(name: string, raw: Record<string, unknown>) {
	const fixture = parseFixture(
		{ name, description: "task 13 inline case", covers: ["R-05"], ...raw },
		name,
	);
	const result = await runFixture(fixture);
	return {
		failures: result.failures,
		said: result.transcript
			.filter((l) => l.who === "assistant")
			.map((l) => l.text)
			.join(" "),
	};
}

/** A business that books 60-minute visits on Monday and Tuesday, 09:00 to 17:00 Toronto. */
export const SCHEDULING = {
	locale: { default_country: "CA", timezone: "America/Toronto" },
	scheduling: {
		enabled: true,
		resource_id: "estimator",
		weekly: [
			{ day: 1, open: "09:00", close: "17:00" },
			{ day: 2, open: "09:00", close: "17:00" },
		],
		slot_minutes: 60,
		min_lead_minutes: 60,
		max_days_ahead: 14,
	},
};
