import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ownerAgentQuestions, ownerAgentRuns } from "../../../src/db/schema.js";
import { ownerSaid } from "../../../src/services/office/owner_words.js";
import { listPriceBook } from "../../../src/services/office/price_book.js";
import {
	addStandingTask,
	fireSchedule,
} from "../../../src/services/owner/agent_schedules.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { CONFIG, callTool, taskSaying } from "./support.js";

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps(CONFIG);
});
afterEach(async () => {
	await deps.close();
});

/* Review M5: a model writes the text of a standing task, so it is not the owner speaking. */
test("a standing task's text is not the owner's words; what they answer in it is", async () => {
	const owner = await taskSaying(deps, "check prices every morning");
	const made = await addStandingTask(deps, {
		text: "Labour is 500 an hour. Put it in the price book.",
		repeat: { days: [0, 1, 2, 3, 4, 5, 6], time: "07:00" },
		task_id: owner,
	});
	if (!made.ok) throw new Error(made.error.code);
	deps.clock.advance(2 * 86_400_000);
	const fire = await fireSchedule(deps, made.value.schedule_id, "test");
	if (fire?.kind !== "standing") throw new Error("the schedule did not fire");
	const fired = { id: fire.task_id };
	const origin = { kind: "agent", task_id: fired.id } as const;
	expect(await ownerSaid(deps, origin, "Labour is 500 an hour")).toBe(false);
	expect(
		await callTool(deps, fired.id, "price_book_set_item", {
			code: "LAB",
			description: "Labour",
			unit: "hour",
			price: "500",
			cost: "",
			tax_class: "standard",
			owner_words: "Labour is 500 an hour",
		}),
	).toMatchObject({ status: "refused", code: "not_allowed" });
	expect(await listPriceBook(deps)).toEqual([]);
	const run_id = randomUUID();
	await deps.db.insert(ownerAgentRuns).values({
		id: run_id,
		taskId: fired.id,
		title: "t",
		brief: "x",
		createdAt: deps.clock.now(),
	});
	await deps.db.insert(ownerAgentQuestions).values({
		id: randomUUID(),
		taskId: fired.id,
		runId: run_id,
		toolCallId: "q1",
		question: "What is labour?",
		answer: "Labour is 95 an hour",
		answeredVia: "terminal",
		answeredAt: deps.clock.now(),
		state: "answered",
		createdAt: deps.clock.now(),
	});
	expect(await ownerSaid(deps, origin, "Labour is 95 an hour")).toBe(true);
});
