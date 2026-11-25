// F-02, Task 6 on a real server: one clock at a time, a lost session is noticed, and the role the
// clock must have. PGlite has one session, so it can show none of this.
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";
import { runClockCommand } from "../../src/cli/clock.js";
import type { DatabaseSession } from "../../src/db/client.js";
import {
	followUpOutbox,
	followUpQueue,
	processHeartbeats,
} from "../../src/db/schema.js";
import {
	FOLLOW_UP_CLOCK_LOCK,
	type SessionLock,
	takeSessionLock,
} from "../../src/db/session_lock.js";
import { runFollowUps } from "../../src/services/follow_ups/run.js";
import { readBeats, touchClock } from "../../src/services/heartbeats.js";
import {
	ADMIN,
	clockCtx,
	depsOf,
	dueJob,
	gate,
	killHolder,
	scratchWith,
	urlOf,
} from "./clock_support.js";
import { createScratchPg, type ScratchPg } from "./support.js";

// Run only through `pnpm test:pg`, which checks the server first. Never printed: PG_TEST_ADMIN_URL.

/** The sessions the lock opened, so that a test can do to one what a pooler would. */
const opened: DatabaseSession[] = [];
vi.mock("../../src/db/client.js", async (original) => {
	const real = await original<typeof import("../../src/db/client.js")>();
	return {
		...real,
		openSession: async (options: Parameters<typeof real.openSession>[0]) => {
			const session = await real.openSession(options);
			opened.push(session);
			return session;
		},
	};
});

const { namespace, key } = FOLLOW_UP_CLOCK_LOCK;
const LOST =
	"clock: the lock session was lost; stopping. Start it again with pnpm clock\n";
const SECOND =
	"clock: another clock is already running on this database; this one stops\n";

let scratch: ScratchPg;
const taken: SessionLock[] = [];
const take = async (url = urlOf(scratch)) => {
	const lock = await takeSessionLock(
		{ connectionString: url },
		FOLLOW_UP_CLOCK_LOCK,
	);
	if (lock !== undefined) taken.push(lock);
	return lock;
};
const sessions = async () =>
	Number(
		(
			await scratch.admin(
				"select count(*)::int as n from pg_stat_activity where datname = current_database() and backend_type = 'client backend'",
			)
		)[0]?.n,
	);
const until = async (done: () => Promise<boolean>) => {
	while (!(await done())) await new Promise((next) => setTimeout(next, 20));
};

beforeAll(async () => {
	scratch = await createScratchPg(ADMIN);
});
afterAll(async () => {
	await scratch?.drop();
});
beforeEach(() => {
	opened.length = 0;
	return async () => {
		for (const lock of taken.splice(0))
			await lock.release().catch(() => undefined);
	};
});

describe("the lock", () => {
	// Catches: no lock; a lock per process; one that is not let go; a refused session left open.
	test("one clock at a time, and the next one when the first lets go", async () => {
		const first = await take();
		expect(await first?.held()).toBe(true);
		const before = await sessions();
		for (let i = 0; i < 3; i++) expect(await take()).toBeUndefined();
		await until(async () => (await sessions()) === before);
		expect(await first?.held()).toBe(true);
		await first?.release();
		const third = await take();
		expect(await third?.held()).toBe(true);
	});

	test("two at the same moment: one has it", async () => {
		const both = await Promise.all([take(), take(), take(), take()]);
		expect(both.filter((lock) => lock !== undefined)).toHaveLength(1);
	});

	// Review Focus 2. Catches: a lock believed because it was once taken; a session that reconnects.
	test("a lost session is noticed, does not come back, and frees the lock for another", async () => {
		const first = await take();
		expect(await first?.held()).toBe(true);
		expect(await killHolder(scratch, namespace)).toBe(1);
		expect(await first?.held()).toBe(false);
		expect(await first?.held()).toBe(false);
		const next = await take();
		expect(await next?.held()).toBe(true);
		expect(await first?.held()).toBe(false);
		await first?.release(); // of a session that is gone: no error
		expect(await next?.held()).toBe(true);
	});

	// Review Focus 2, the pooler. Catches: `select 1` as the question (the session answers and the
	// lock is gone), and one that asks whether anybody holds it (another clock does).
	test("a session that is alive but has not the lock any more does not hold it", async () => {
		const first = await take();
		expect(opened).toHaveLength(1); // takeSessionLock opened it through src/db/client.js
		await opened[0]?.query("select pg_catalog.pg_advisory_unlock_all()");
		expect(await first?.held()).toBe(false);
		const next = await take();
		expect(await next?.held()).toBe(true);
		expect(await first?.held()).toBe(false);
	});

	// Catches: the question without objsubid, or without the second key: another kind of lock of this
	// very session whose numbers look the same.
	test("another lock of the same session is not this one", async () => {
		const first = await take();
		const session = opened[0];
		await session?.query("select pg_catalog.pg_advisory_unlock_all()");
		await session?.query("select pg_catalog.pg_advisory_lock($1::bigint)", [
			String((BigInt(namespace) << 32n) + BigInt(key)),
		]);
		expect(await first?.held()).toBe(false);
		await session?.query("select pg_catalog.pg_advisory_lock($1::int4, 2)", [
			namespace,
		]);
		expect(await first?.held()).toBe(false);
	});

	test("another database's clock is another lock", async () => {
		const other = await createScratchPg(ADMIN);
		try {
			const here = await take();
			const there = await take(urlOf(other));
			expect([await here?.held(), await there?.held()]).toEqual([true, true]);
			await here?.release();
			expect(await there?.held()).toBe(true);
			await there?.release();
		} finally {
			await other.drop();
		}
	});

	test("the two numbers are the design's: NCLK, 1", () => {
		expect([namespace, key]).toEqual([0x4e43_4c4b, 1]);
	});
});

describe("two commands", () => {
	beforeEach(async () => {
		await depsOf(scratch, "owner").db.delete(processHeartbeats);
	});

	test("the second says so and does nothing; the first, its session ended, stops too", async () => {
		const deps = depsOf(scratch, "owner");
		const waiting = gate();
		const inWait = gate();
		let passes = 0;
		const pass = async () => {
			passes++;
			return runFollowUps(deps, { now: deps.clock.now() });
		};
		const first = clockCtx(deps, () => take(), {
			pass,
			wait: async () => {
				inWait.open();
				await waiting.opened;
				return true;
			},
		});
		const running = runClockCommand([], first);
		await Promise.race([inWait.opened, running]);
		expect(passes).toBe(1);
		const second = clockCtx(depsOf(scratch, "owner"), () => take(), { pass });
		expect(await runClockCommand([], second)).toBe(1);
		expect(second.said).toBe(SECOND);
		expect(passes).toBe(1);
		expect(await killHolder(scratch, namespace)).toBe(1);
		waiting.open();
		expect(await running).toBe(1);
		expect(first.said).toContain(LOST);
		expect(passes).toBe(1);
	});

	// The lock is lost in the middle of a pass and the next clock starts at once: both passes are
	// under way. Catches: a clock that goes on to another pass, and an engine that delivers twice.
	test("a session lost in the middle of a pass: that clock finishes it and stops, and the message goes once", async () => {
		const owner = depsOf(scratch, "owner");
		await dueJob(owner);
		const one = depsOf(scratch, "owner", owner.clock);
		const other = depsOf(scratch, "owner", owner.clock);
		const begun = gate();
		const go = gate();
		let passes = 0;
		const first = clockCtx(one, () => take(), {
			pass: async () => {
				passes++;
				begun.open();
				await go.opened;
				return {
					...(await runFollowUps(one, { now: one.clock.now() })),
					more: true, // it would run again at once
				};
			},
			wait: async () => true,
		});
		const running = runClockCommand([], first);
		await Promise.race([begun.opened, running]);
		expect(await killHolder(scratch, namespace)).toBe(1);
		const second = clockCtx(other, () => take());
		const both = [running, runClockCommand([], second)];
		go.open();
		expect(await Promise.all(both)).toEqual([1, 0]);
		expect(first.said).toContain(LOST);
		expect(passes).toBe(1);
		expect(await owner.db.select().from(followUpOutbox)).toHaveLength(1);
		expect(
			(await owner.db.select().from(followUpQueue)).map((r) => r.state),
		).toEqual(["sent"]);
	});
});

describe("the clock's role", () => {
	let office: ScratchPg;
	let runtime: ScratchPg;
	beforeAll(async () => {
		office = await scratchWith("office");
		runtime = await scratchWith("public");
	});
	afterAll(async () => {
		await office?.drop();
		await runtime?.drop();
	});

	test("the office role takes the lock, says it started, runs a whole pass and says so", async () => {
		const owner = depsOf(office, "owner");
		await dueJob(owner);
		const deps = depsOf(office, "runtime", owner.clock);
		await touchClock(deps);
		const c = clockCtx(deps, () => take(urlOf(office, "runtime")));
		expect(await runClockCommand([], c)).toBe(0);
		expect(await owner.db.select().from(followUpOutbox)).toMatchObject([
			{ simulated: true },
		]);
		expect((await readBeats(owner)).clock).toMatchObject({
			last_ok_at: owner.clock.now(),
			last_error_kind: null,
		});
	});

	// Catches: a clock on the public role that sends the whole queue and looks as if it never ran.
	test("the public role is refused before any pass, and lets the lock go", async () => {
		const owner = depsOf(runtime, "owner");
		await dueJob(owner);
		const deps = depsOf(runtime, "runtime", owner.clock);
		const url = urlOf(runtime, "runtime");
		const c = clockCtx(deps, () => take(url));
		expect(await runClockCommand([], c)).toBe(1);
		expect(c.said).toBe(
			"clock: refusing to start: this database role may not record the clock's run; connect as the office role\n",
		);
		expect(await owner.db.select().from(followUpQueue)).toEqual([]);
		expect((await readBeats(owner)).clock).toBeNull();
		expect(await take(url)).toBeDefined();
	});
});
