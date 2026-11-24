import { afterEach, describe, expect, test } from "vitest";
import { AUTOMATION_FUNCTIONS } from "../../../src/domain/automations/index.js";
import { playScenario } from "../../../src/services/follow_ups/scenarios.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { CONFIG, outbox, type World } from "./support.js";

/*
 * Every one of the 30 functions, alone in its own seeded world at a fixed clock: exactly one
 * SIMULATED outbox row, one owner task (14), or an explicit reason why the engine sends
 * nothing for it (the calls themselves). Nothing is transmitted.
 */

const INBOUND = [6, 17, 19, 21, 30];
const OWNER_TASK = [14];
const EXPECTED_TRIGGER: Readonly<Record<number, string>> = {
	1: "missed_call",
	2: "reminder_before_visit",
	3: "review_after_completion",
	4: "new_lead_not_reached",
	5: "past_customer_inactive",
	7: "pre_season",
	8: "estimate_day_2_5_10",
	9: "review_after_completion",
	10: "owner_alert",
	11: "cold_lead_30_60_90",
	12: "hold_not_gone_ahead",
	13: "reminder_other_appointment_types",
	15: "referral_after_job",
	16: "first_reply_written",
	18: "job_event_sendable",
	20: "review_after_completion",
	22: "check_in_after_completion",
	23: "repeat_customer_offer",
	24: "no_show_rebook",
	25: "announcement_run",
	26: "missed_call",
	27: "product_quote_day_2_5_10",
	28: "review_after_completion",
	29: "pre_season",
};

let deps: TestDeps;
afterEach(async () => {
	await deps?.close();
});

describe("each of the 30 functions, seeded, at a fixed clock", () => {
	test("the 30 are the registry's 30, each once", () => {
		const numbers = AUTOMATION_FUNCTIONS.map((f) => f.number).sort(
			(a, b) => a - b,
		);
		expect(numbers).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
		expect(
			[
				...INBOUND,
				...OWNER_TASK,
				...Object.keys(EXPECTED_TRIGGER).map(Number),
			].sort((a, b) => a - b),
		).toEqual(numbers);
	});

	test.each(Array.from({ length: 30 }, (_, i) => i + 1))(
		"function %i",
		async (number) => {
			deps = await createTestDeps(CONFIG);
			const world = {
				deps,
				advance: (ms: number) => deps.clock.advance(ms),
			};
			const result = await playScenario(world, number);
			const rows = await outbox({ deps } as World);
			if (INBOUND.includes(number)) {
				expect(result.outcome).toBe("refused");
				expect(result).toHaveProperty(
					"reason",
					expect.stringContaining("inbound"),
				);
				expect(rows).toEqual([]);
				return;
			}
			if (OWNER_TASK.includes(number)) {
				expect(result.outcome).toBe("owner_task");
				expect(rows).toEqual([]);
				return;
			}
			expect(result).toMatchObject({
				outcome: "simulated",
				trigger_id: EXPECTED_TRIGGER[number],
			});
			expect(rows).toHaveLength(1);
			expect(rows[0]?.simulated).toBe(true);
			expect(rows[0]?.body).not.toMatch(/\{\{/);
		},
	);
});
