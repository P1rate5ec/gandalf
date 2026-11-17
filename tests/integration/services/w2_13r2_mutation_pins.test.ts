// OP-18: tests for the reviewer's mutation survivors (real test gaps of round 1). Each passes
// today and is a regression pin; each fails under its mutation:
// - `covers` always true (spool_lines.ts): an earlier line's own content would be marked applied
//   with a later line that does not hold it, and removed unapplied;
// - a merge into an imported call without the simulated-versus-real refusal (spool_import.ts).
// The third survivor, the withdrawal keeping the phone, is pinned with OP-12
// (w2_13r2_card_withdrawn.test.ts, OP-18a).
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { covers } from "../../../src/adapters/spool/spool_lines.js";
import { calls } from "../../../src/db/schema.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { createTestDeps, START, type TestDeps } from "./support.js";
import {
	callByProviderId,
	expectEachTurnOnce,
	ListingSpool,
	linesOf,
	spoolDir,
	storedPairs,
} from "./w2_13r_support.js";

let deps: TestDeps | undefined;
let tmp: ReturnType<typeof spoolDir> | undefined;
afterEach(async () => {
	await deps?.close();
	deps = undefined;
	tmp?.remove();
	tmp = undefined;
});

const base: SpoolRecord = {
	spool_id: "00000000-0000-4000-8000-0000000000c0",
	recorded_at: START.toISOString(),
	call: {
		provider: "testvoice",
		provider_call_id: "pc-mutation",
		from_e164: null,
		to_e164: null,
	},
	captured: { name: "Zorbo Testcaller" },
	turns: [
		{ role: "assistant", text: "Hello" },
		{ role: "caller", text: "the roof leaks" },
	],
	reason: "database_unavailable",
};

describe("OP-18 mutation pins: covers is exact", () => {
	test("OP-18b regression pin: covers is false whenever the earlier line holds anything the later lacks", () => {
		expect(covers(base, base)).toBe(true);
		const missingTurn = { ...base, turns: base.turns.slice(0, 1) };
		expect(covers(missingTurn, base)).toBe(false);
		const missingPhone = { ...base };
		const withPhone = {
			...base,
			captured: { ...base.captured, phone: "+14165550123" },
		};
		expect(covers(missingPhone, withPhone)).toBe(false);
		expect(covers({ ...base, captured: { name: "Another Name" } }, base)).toBe(
			false,
		);
		expect(covers(base, { ...base, urgent: true })).toBe(false);
		expect(covers({ ...base, simulated: true }, base)).toBe(false);
		expect(covers({ ...base, reason: "finalize_failed" }, base)).toBe(false);
		expect(
			covers(
				{ ...base, call: { ...base.call, provider_call_id: "other" } },
				base,
			),
		).toBe(false);
		const twice = {
			...base,
			turns: [...base.turns, ...base.turns.slice(1, 2)],
		};
		expect(covers(base, twice), "a turn said twice must be held twice").toBe(
			false,
		);
	});

	test("OP-18c regression pin: a later line that does not hold an earlier line's turns never removes that line unapplied", async () => {
		tmp = spoolDir("w2-13r2-op18c-");
		deps = await createTestDeps();
		const spool = new FileLeadSpool(tmp.dir);
		// A resumed session's attempt: only its own turns (the earlier line's are not in it).
		const later: SpoolRecord = {
			...base,
			turns: [{ role: "caller", text: "and the gutter too" }],
		};
		await spool.append(base);
		await spool.append(later);
		for (let run = 0; run < 3; run++) {
			const report = await replaySpool(spool, deps);
			expect(report.failed).toEqual([]);
		}
		const call = await callByProviderId(deps.db, "pc-mutation");
		await expectEachTurnOnce(deps.db, call.id, [base, later]);
		expect(linesOf(tmp.file)).toEqual([]);
	});
});

describe("OP-18 mutation pins: a merge refuses simulated against real", () => {
	for (const [label, first, attempt, code] of [
		[
			"a real call's row, a simulated later attempt",
			base,
			{ ...base, simulated: true },
			"real_row",
		],
		[
			"a simulated call's row, a real later attempt",
			{ ...base, simulated: true },
			base,
			"simulated_row",
		],
	] as [string, SpoolRecord, SpoolRecord, string][])
		test(`OP-18d regression pin, ${label}: the later attempt is refused with its code and the call id; the row is untouched`, async () => {
			deps = await createTestDeps();
			expect(
				(await replaySpool(new ListingSpool([first]), deps)).imported,
			).toBe(1);
			const call = await callByProviderId(deps.db, "pc-mutation");
			const before = await storedPairs(deps.db, call.id);
			const later = {
				...attempt,
				turns: [
					...attempt.turns,
					{ role: "caller" as const, text: "a forged later turn" },
				],
			};
			const report = await replaySpool(new ListingSpool([later]), deps);
			expect(report.imported + report.already_imported).toBe(0);
			expect(report.failed).toEqual([
				expect.objectContaining({
					spool_id: base.spool_id,
					code,
					call_id: call.id,
				}),
			]);
			expect(await storedPairs(deps.db, call.id)).toEqual(before);
			const [row] = await deps.db
				.select()
				.from(calls)
				.where(eq(calls.id, call.id));
			expect(row?.isSimulated).toBe(first.simulated === true);
		});
});
