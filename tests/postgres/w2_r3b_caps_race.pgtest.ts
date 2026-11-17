// D-030 round 2, CAP-7 (CR-1) on a real PostgreSQL server: the number of model-path calls in a
// window never goes over the limit when calls start concurrently and their rows land in a
// different order from their start times. The rule: a call counts every row of its bucket
// already stored in the window, whatever that row's start time.
//
// Two proofs per bucket (per-number, shared, withheld):
// - deterministic: call A has read the clock (START) and its insert is held back by an
//   uncommitted row with the same provider call id in another session (the unique key makes
//   A's insert wait). While it waits, a call B from ANOTHER PROCESS (a row committed by a
//   different server session, started 1 ms after A) is stored. A must count B. Serialising
//   calls inside this process cannot help, because B never passes through it.
// - rounds: many concurrent greetings from fresh pools, each on its own server session, over
//   several windows; no round may go over the limit. This is the reviewer's PG-RACE (with a
//   clock that ticks 1 ms per reading); it fails only sometimes against the code under
//   review, so the deterministic proof backs it.
// - skewed rounds: the same, but the start times run against the order the calls are sent
//   (several processes whose clocks or scheduling disagree), so it fails reliably.
//
// Run only through `pnpm test:pg`.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ManualClock } from "../../src/adapters/clock/manual.js";
import { START } from "../integration/services/support.js";
import {
	identified,
	type Path,
} from "../unit/receptionist/w2_r3_caps_support.js";
import { createScratchPg, type ScratchPg } from "./support.js";
import {
	type BusinessConfig,
	capConfig,
	grantRuntime,
	greetingPath,
	sessionFactory,
	TickingClock,
	waitForLockWaiters,
	watch,
} from "./w2_r3b_pg_support.js";

const ADMIN = process.env.PG_TEST_ADMIN_URL as string;
const DAY_MS = 86_400_000;

let scratch: ScratchPg;
beforeAll(async () => {
	scratch = await createScratchPg(ADMIN);
	await grantRuntime(scratch);
});
afterAll(async () => {
	await scratch?.drop();
});

const newSession = sessionFactory("w2r3b-race");

interface BucketCase {
	bucket: string;
	/** Limits that make only this bucket bite, at 1 (deterministic) or 3 (rounds). */
	config: (limit: number) => BusinessConfig;
	/** Caller IDs of A and B in the deterministic proof. */
	a: string | null;
	b: string | null;
	/** Caller ID of the i-th call of round r in the rounds proof. */
	from: (round: number, i: number) => string | null;
}

const BUCKETS: BucketCase[] = [
	{
		bucket: "per-number",
		config: (limit) => capConfig(100_000, 100_000, limit),
		a: identified(21),
		b: identified(21),
		from: (round) => identified(30 + round),
	},
	{
		bucket: "shared",
		config: (limit) => capConfig(100_000, limit, 100_000),
		a: identified(22),
		b: identified(23),
		from: (_round, i) => identified(60 + i),
	},
	{
		bucket: "withheld",
		config: (limit) => capConfig(limit, 100_000, 100_000),
		a: null,
		b: null,
		from: () => null,
	},
];

describe.each(BUCKETS)("CAP-7 (CR-1) on PostgreSQL, $bucket bucket", (c) => {
	const at = (days: number) => new Date(START.getTime() + days * DAY_MS);
	const offset = { "per-number": 100, shared: 200, withheld: 300 }[
		c.bucket
	] as number;

	test(`CAP-7 deterministic, ${c.bucket}: A's insert waits while B (another process, started 1 ms after A) is stored; with limit 1, A is capped`, async () => {
		const t0 = at(offset);
		const pool = scratch.connect("runtime", 2);
		const holder = await scratch.client("owner");
		const other = await scratch.client("owner");
		const aId = `w2r3b-det-${c.bucket}-a`;
		let holding = false;
		try {
			// The gate: an uncommitted row with A's provider call id makes A's insert wait.
			await holder.query("begin");
			holding = true;
			await holder.query(
				`insert into calls (id, direction, provider, provider_call_id, from_e164, started_at, is_simulated, created_at)
				 values (gen_random_uuid(), 'inbound', 'sim', $1, $2, $3, false, $3)`,
				[aId, c.a, t0],
			);
			const a = newSession(pool.db, new ManualClock(t0), c.config(1), c.a, aId);
			const aPath = watch(greetingPath(a));
			await waitForLockWaiters(scratch, 1, aPath.promise, "A's insert");
			// B, from another process: started 1 ms after A, stored (committed) while A waits.
			const bStart = new Date(t0.getTime() + 1);
			await other.query(
				`insert into calls (id, direction, provider, provider_call_id, from_e164, started_at, is_simulated, created_at)
				 values (gen_random_uuid(), 'inbound', 'sim', $1, $2, $3, false, $3)`,
				[`w2r3b-det-${c.bucket}-b`, c.b, bStart],
			);
			// Release the gate: A's own row lands now, after B's.
			await holder.query("rollback");
			holding = false;
			const got = await aPath.promise;
			await a.end("caller_hangup");
			expect(got).toBe("capped");
		} finally {
			if (holding) await holder.query("rollback").catch(() => {});
			await holder.end().catch(() => {});
			await other.end().catch(() => {});
			await pool.close();
		}
	});

	test(`CAP-7 rounds, ${c.bucket}: 20 rounds of 30 concurrent greetings, each on its own runtime session; limit 3; no round over the limit`, async () => {
		const ROUNDS = 20;
		const CALLS = 30;
		const LIMIT = 3;
		const clock = new TickingClock(at(offset + 10));
		const config = c.config(LIMIT);
		const perRound: number[] = [];
		const others: Path[] = [];
		for (let round = 0; round < ROUNDS; round++) {
			// A fresh pool per round: every call waits for its own new connection, so the order
			// rows land in differs from the order the calls read the clock.
			const pool = scratch.connect("runtime", CALLS);
			try {
				const got = await Promise.all(
					Array.from({ length: CALLS }, async (_, i) => {
						const s = newSession(pool.db, clock, config, c.from(round, i));
						const path = await greetingPath(s);
						await s.end("caller_hangup");
						return path;
					}),
				);
				perRound.push(got.filter((p) => p === "model").length);
				others.push(...got.filter((p) => p === "other"));
			} finally {
				await pool.close();
			}
			// The next round in a window of its own.
			clock.jump(2 * DAY_MS);
		}
		expect(others).toEqual([]);
		expect(
			perRound.filter((n) => n > LIMIT),
			`model-path calls per round (limit ${LIMIT}): ${perRound.join(",")}`,
		).toEqual([]);
	});

	test(`CAP-7 skewed rounds, ${c.bucket}: 10 rounds of 30 concurrent greetings whose start times run against the order they are sent (several processes, clocks that disagree); limit 3; no round over the limit`, async () => {
		const ROUNDS = 10;
		const CALLS = 30;
		const LIMIT = 3;
		const config = c.config(LIMIT);
		const perRound: number[] = [];
		const others: Path[] = [];
		for (let round = 0; round < ROUNDS; round++) {
			// Each round in a window of its own; the i-th call sent reads a start time
			// (CALLS - i) ms into it, so rows tend to land latest-start first.
			const base = at(offset + 60 + 2 * round).getTime();
			const pool = scratch.connect("runtime", CALLS);
			try {
				const got = await Promise.all(
					Array.from({ length: CALLS }, async (_, i) => {
						const s = newSession(
							pool.db,
							new ManualClock(new Date(base + (CALLS - i))),
							config,
							c.from(round, i),
						);
						const path = await greetingPath(s);
						await s.end("caller_hangup");
						return path;
					}),
				);
				perRound.push(got.filter((p) => p === "model").length);
				others.push(...got.filter((p) => p === "other"));
			} finally {
				await pool.close();
			}
		}
		expect(others).toEqual([]);
		expect(
			perRound.filter((n) => n > LIMIT),
			`model-path calls per round (limit ${LIMIT}): ${perRound.join(",")}`,
		).toEqual([]);
	});
});
