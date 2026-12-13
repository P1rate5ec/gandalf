// The owner's assistant and routines (D-156): code reads the words, the owner approves the
// read-back code wrote, and a structure the model made passes the same gate.
import { afterEach, beforeEach, expect, test } from "vitest";
import { listRoutines } from "../../../src/services/recurring/routines.js";
import { createOwnerRegistry } from "../../../src/tools/owner/index.js";
import { toolBench } from "../owner/tool_bench.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	type TestDeps,
} from "../services/support.js";

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps(SCHEDULING_CONFIG);
});
afterEach(() => deps.close());

const NONE = { days: [], day_of_month: 0, nth: "none", weekday: -1 } as const;

test("words to a read-back, saved with the owner's yes to exactly that", async () => {
	const bench = await toolBench(deps);
	expect(bench.gate("read_routine_words", { words: "x" })).toBe("run");
	const read = await bench.run("read_routine_words", {
		words: "every Monday at 8, check unpaid invoices and tell me",
	});
	expect(read).toMatchObject({
		status: "ok",
		data: {
			ask_owner:
				"Every Monday at 8:00 AM Toronto time: check unpaid invoices and tell me. Save?",
			to_save: {
				kind: "weekly",
				days: [1],
				day_of_month: 0,
				nth: "none",
				weekday: -1,
				time: "08:00",
				instruction: "check unpaid invoices and tell me",
			},
		},
	});
	const to_save = (read.data as { to_save: Record<string, unknown> }).to_save;
	expect(bench.gate("save_routine", to_save)).toBe("approve");
	expect(await listRoutines(deps)).toEqual([]);
	const saved = await bench.run("save_routine", to_save);
	expect(saved).toMatchObject({
		status: "ok",
		data: { saved: true, state: "active" },
	});
	expect(bench.said()).toBe(
		"save this routine: Every Monday at 8:00 AM Toronto time: check unpaid invoices and tell me.",
	);
	expect(bench.asked()).toMatchObject({
		read_back:
			"Every Monday at 8:00 AM Toronto time: check unpaid invoices and tell me.",
		timezone: "America/Toronto",
	});
	expect(await listRoutines(deps)).toHaveLength(1);
});

test("not clear: one question back, nothing saved", async () => {
	const bench = await toolBench(deps);
	expect(
		await bench.run("read_routine_words", {
			words: "every Monday at 4, check invoices",
		}),
	).toMatchObject({
		status: "refused",
		code: "not_understood",
		data: {
			question: "4 in the morning or in the afternoon? Say 4 AM or 4 PM.",
		},
	});
});

test("a model's structure: stray fields and impossible days are refused, not repaired", async () => {
	const bench = await toolBench(deps);
	expect(
		await bench.run("save_routine", {
			...NONE,
			kind: "daily",
			days: [1],
			time: "08:00",
			instruction: "x",
		}),
	).toMatchObject({ status: "refused", code: "not_a_schedule" });
	expect(
		await bench.run("save_routine", {
			...NONE,
			kind: "monthly_day",
			day_of_month: 31,
			time: "08:00",
			instruction: "pay rent",
		}),
	).toMatchObject({ status: "refused", code: "day_not_in_every_month" });
	expect(await listRoutines(deps)).toEqual([]);
	// A good one from the model is shown in code's words.
	await bench.run("save_routine", {
		...NONE,
		kind: "monthly_weekday",
		nth: "first",
		weekday: 1,
		time: "09:00",
		instruction: "list stale leads",
	});
	expect(bench.said()).toBe(
		"save this routine: On the first Monday of every month at 9:00 AM Toronto time: list stale leads.",
	);
});

test("list, pause, run now, history; delete asks", async () => {
	const bench = await toolBench(deps);
	await bench.run("save_routine", {
		...NONE,
		kind: "daily",
		time: "08:00",
		instruction: "read me the day",
	});
	const listed = await bench.run("list_routines", {});
	const [one] = (listed.data as { routines: { routine_id: string }[] })
		.routines;
	const id = String(one?.routine_id);
	// The owner's words go out fenced, not in data.
	expect(JSON.stringify(listed.data)).not.toContain("read me the day");
	expect(listed.untrusted?.[0]?.source).toBe("routine.read_back");
	expect(
		bench.gate("change_routine", { routine_id: id, action: "pause" }),
	).toBe("run");
	expect(
		bench.gate("change_routine", { routine_id: id, action: "delete" }),
	).toBe("approve");
	expect(
		await bench.run("change_routine", { routine_id: id, action: "pause" }),
	).toMatchObject({ status: "ok", data: { state: "paused" } });
	expect(
		await bench.run("change_routine", { routine_id: id, action: "run_now" }),
	).toMatchObject({
		status: "ok",
		data: { run: { trigger: "run_now", state: "due" } },
	});
	expect(await bench.run("routine_history", { routine_id: id })).toMatchObject({
		status: "ok",
		data: { runs: [{ state: "due" }] },
	});
	await bench.run("change_routine", { routine_id: id, action: "delete" });
	expect(bench.said()).toBe(
		"delete the routine: Every day at 8:00 AM Toronto time: read me the day.",
	);
	expect(await listRoutines(deps)).toEqual([]);
});

test("the schemas hold no union and no optional field", () => {
	const specs = createOwnerRegistry().specs([
		"read_routine_words",
		"save_routine",
		"list_routines",
		"routine_history",
		"change_routine",
	]);
	expect(specs).toHaveLength(5);
	const text = JSON.stringify(specs.map((s) => s.input_schema));
	expect(text).not.toMatch(/anyOf|oneOf/);
	for (const s of specs) {
		const schema = s.input_schema as {
			properties?: object;
			required?: string[];
		};
		expect(Object.keys(schema.properties ?? {}).sort()).toEqual(
			[...(schema.required ?? [])].sort(),
		);
	}
});
