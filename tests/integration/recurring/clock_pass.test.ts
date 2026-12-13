// The clock's pass makes routines due (D-156): one line said, follow-ups untouched, and a failure
// of the routines' part does not fail the follow-ups' pass.
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, expect, test } from "vitest";
import { type ClockContext, clockPass } from "../../../src/cli/clock.js";
import { ownerRoutineRuns } from "../../../src/db/schema.js";
import {
	proposeFromWords,
	saveRoutine,
} from "../../../src/services/recurring/routines.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	type TestDeps,
} from "../services/support.js";

let deps: TestDeps;
let said = "";
beforeEach(async () => {
	deps = await createTestDeps(SCHEDULING_CONFIG);
	said = "";
});
afterEach(() => deps.close());

const ctx = (): ClockContext => ({
	deps,
	lock: async () => undefined,
	wait: async () => false,
	stopped: () => true,
	stdout: (text) => {
		said += text;
	},
	stderr: (text) => {
		said += text;
	},
});

async function save(words: string): Promise<void> {
	const p = proposeFromWords(deps, words);
	if (!p.ok) throw new Error(p.error.code);
	const saved = await saveRoutine(deps, { ...p.value, via: "assistant" });
	if (!saved.ok) throw new Error(saved.error.code);
}

test("a due routine is marked due by the pass and said in one line", async () => {
	await save("every day at 8 am, read me the day");
	deps.clock.advance(24 * 3_600_000);
	const report = await clockPass(ctx());
	expect(report.switches_readable).toBe(true);
	expect(said).toBe("clock: routines due 1\n");
	expect(await deps.db.select().from(ownerRoutineRuns)).toHaveLength(1);
	said = "";
	await clockPass(ctx());
	expect(said).toBe("");
});

test("the routines' trouble is said and the pass still reports the follow-ups", async () => {
	await deps.db.execute(
		sql.raw("alter table owner_routines rename to owner_routines_gone"),
	);
	const report = await clockPass(ctx());
	expect(report.switches_readable).toBe(true);
	expect(said).toBe(
		"clock: routines failed this pass; next pass tries again\n",
	);
});
