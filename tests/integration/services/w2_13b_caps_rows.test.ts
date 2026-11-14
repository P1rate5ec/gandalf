// Task 13b Part F (re-specified on the flag), at the cap query: rows marked is_simulated
// (the simulator, the developer chat, the seed) are excluded from both counts; every other
// row counts, including a row whose flag was never set (fail closed).
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { calls } from "../../../src/db/schema.js";
import {
	DEMO_PHONE_PREFIX,
	seedDemoData,
} from "../../../src/services/demo_seed.js";
import { checkSpendCaps } from "../../../src/services/spend_caps.js";
import { createTestDeps, START, type TestDeps } from "./support.js";

const PHONE = "+14165550123";
const DEMO_FROM = `${DEMO_PHONE_PREFIX}0101`;
const PROBE_ID = "00000000-0000-4000-8000-0000000003ff";

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps();
});
afterEach(async () => {
	await deps.close();
});

async function insertCall(
	n: number,
	from: string,
	flag: { isSimulated?: boolean; isSeeded?: boolean },
): Promise<void> {
	await deps.db.insert(calls).values({
		direction: "inbound",
		provider: "testvoice",
		providerCallId: `rows-${n}`,
		fromE164: from,
		startedAt: new Date(START.getTime() - 60_000 * n),
		...flag,
	});
}

const verdictFor = (from: string) =>
	checkSpendCaps(deps, {
		call_id: PROBE_ID,
		from_e164: from,
		started_at: START,
	});

describe("the cap query excludes simulated and seeded rows (Task 13b Part F)", () => {
	test("simulated and seeded rows do not count; real rows, flag set or omitted, do", async () => {
		const seeded = await seedDemoData(deps, {
			nodeEnv: "test",
			forceDemo: false,
		});
		expect(seeded.ok && seeded.value.calls).toBe(1);
		await insertCall(1, PHONE, { isSimulated: true });
		await insertCall(2, PHONE, { isSimulated: true, isSeeded: true });
		await insertCall(3, PHONE, { isSimulated: false });
		await insertCall(4, PHONE, {});
		expect(await deps.db.select().from(calls)).toHaveLength(5);
		const verdict = await verdictFor(PHONE);
		expect(verdict.calls_from_number).toBe(2);
		expect(verdict.calls_total).toBe(2);
		const demo = await verdictFor(DEMO_FROM);
		expect(demo.calls_from_number).toBe(0);
	});

	test("a NULL flag cannot be stored: the column is NOT NULL, so no row escapes the count that way", async () => {
		await expect(
			deps.db.execute(
				sql`insert into calls (direction, provider, provider_call_id, from_e164, started_at, is_simulated) values ('inbound', 'testvoice', 'rows-null', ${PHONE}, ${START.toISOString()}, null)`,
			),
		).rejects.toThrow();
		await insertCall(5, PHONE, {});
		expect((await verdictFor(PHONE)).calls_from_number).toBe(1);
	});
});
