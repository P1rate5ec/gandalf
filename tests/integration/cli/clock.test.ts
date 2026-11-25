// F-02, Task 6: `pnpm clock` over the real engine (PGlite) and a fake lock. The lock itself, the
// roles and the process are proved in tests/postgres/clock_lock.pgtest.ts.
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { type ClockContext, runClockCommand } from "../../../src/cli/clock.js";
import { stoppableWait } from "../../../src/cli/stoppable_wait.js";
import { runFollowUps } from "../../../src/services/follow_ups/run.js";
import { readBeats } from "../../../src/services/heartbeats.js";
import {
	approved,
	completedJob,
	contactWith,
	createWorld,
	HOUR,
	MINUTE,
	off,
	on,
	outbox,
	queue,
	type World,
} from "../follow_ups/support.js";
import { auditRows } from "../services/support.js";
import { runCli } from "./run_cli.js";

let w: World;
const worlds: World[] = [];
afterEach(async () => {
	for (const world of worlds.splice(0)) await world.close();
});

async function reviewWorld(): Promise<World> {
	const world = await createWorld({
		review_wait_minutes: 60,
		review_link: "https://reviews.example/leave",
	});
	worlds.push(world);
	await approved(world, "review_after_completion");
	return world;
}
async function dueJob(world: World): Promise<string> {
	const contact = await contactWith(world);
	await completedJob(world, contact.id);
	world.advance(2 * HOUR);
	return contact.phone;
}
const rename = (from: string, to: string) =>
	w.deps.db.execute(sql.raw(`alter table ${from} rename to ${to}`));
const beat = async () => (await readBeats(w.deps)).clock;

interface Run extends ClockContext {
	said: string;
	asked: number;
	released: number;
}
/** One pass, unless `over.wait` says otherwise. */
function ctx(
	world: World,
	over: Partial<ClockContext> & { held?: () => Promise<boolean> } = {},
): Run {
	const { held = async () => true, ...rest } = over;
	const out = (text: string) => {
		c.said += text;
	};
	const c: Run = {
		said: "",
		asked: 0,
		released: 0,
		deps: world.deps,
		lock: async () => {
			c.asked++;
			return {
				held,
				release: async () => {
					c.released++;
				},
			};
		},
		wait: async () => false,
		stopped: () => false,
		stdout: out,
		stderr: out,
		...rest,
	};
	return c;
}

describe("what it carries out", () => {
	test("no button pressed: with the function on the message is in the test outbox; with it off nothing is", async () => {
		w = await reviewWorld();
		await dueJob(w);
		expect(await runClockCommand([], ctx(w))).toBe(0);
		expect(await outbox(w)).toEqual([]);
		await on(w, 3);
		expect(await runClockCommand([], ctx(w))).toBe(0);
		expect(await outbox(w)).toMatchObject([{ simulated: true }]);
		expect(await beat()).toMatchObject({
			last_ok_at: w.now(),
			last_error_kind: null,
		});
	});

	test("rows queued earlier are closed when their switch is off now", async () => {
		w = await reviewWorld();
		await dueJob(w);
		await on(w, 3);
		await runFollowUps(w.deps, { now: w.now(), max_claims: 0 });
		await off(w, 3);
		expect(await runClockCommand([], ctx(w))).toBe(0);
		expect((await queue(w)).map((r) => [r.state, r.closedReason])).toEqual([
			["skipped", "switch_off"],
		]);
		expect(await outbox(w)).toEqual([]);
	});

	test("rows queued earlier are carried out when it is still on", async () => {
		w = await reviewWorld();
		await dueJob(w);
		await on(w, 3);
		await runFollowUps(w.deps, { now: w.now(), max_claims: 0 });
		expect(await runClockCommand([], ctx(w))).toBe(0);
		expect(await outbox(w)).toMatchObject([{ simulated: true }]);
	});

	// Each pass is at its own time. Catches a `now` read once, at the start: what falls due while the
	// clock runs would never go.
	test("a message that falls due while it runs goes on a later pass, once", async () => {
		w = await reviewWorld();
		const contact = await contactWith(w);
		await completedJob(w, contact.id);
		await on(w, 3);
		let waits = 0;
		const c = ctx(w, {
			wait: async () => {
				w.advance(30 * MINUTE);
				return ++waits < 6;
			},
		});
		expect(await runClockCommand([], c)).toBe(0);
		expect(await outbox(w)).toHaveLength(1);
		expect(await auditRows(w.deps.db, "follow_up_run")).toHaveLength(1);
		// Six passes, 30 minutes apart; the last one is what the row says.
		expect(await beat()).toMatchObject({
			last_ok_at: new Date(w.now().getTime() - 30 * MINUTE),
		});
	});

	test("unreadable switches are a failed pass", async () => {
		w = await reviewWorld();
		await dueJob(w);
		await rename("follow_up_switches", "gone");
		const c = ctx(w);
		expect(await runClockCommand([], c)).toBe(0);
		expect(await beat()).toMatchObject({
			last_ok_at: null,
			last_error_kind: "switches_unreadable",
		});
		expect(c.said).toContain(
			"clock: pass failed (switches_unreadable); next in 60 s",
		);
		expect(await auditRows(w.deps.db, "follow_up_run")).toEqual([]);
	});

	// The clock keeps passing. Review Focus 5 with the real table.
	test("a heartbeat that cannot be written any more does not stop the follow-ups", async () => {
		w = await reviewWorld();
		await dueJob(w);
		let passes = 0;
		const c = ctx(w, {
			pass: async () => {
				passes++;
				const done = await runFollowUps(w.deps, { now: w.now() });
				return done;
			},
			wait: async () => {
				if (passes > 1) return false;
				await rename("process_heartbeats", "gone");
				await on(w, 3);
				return true;
			},
		});
		expect(await runClockCommand([], c)).toBe(0);
		expect(passes).toBe(2);
		expect(await outbox(w)).toHaveLength(1);
		expect(c.said).toContain("clock: heartbeat_failed");
		expect(c.said).not.toMatch(/process_heartbeats|relation/);
	});

	test("nothing it says names a person, a number or a word of a message", async () => {
		w = await reviewWorld();
		const phone = await dueJob(w);
		await on(w, 3);
		const c = ctx(w);
		expect(await runClockCommand([], c)).toBe(0);
		expect(c.said).toContain(
			"clock: running, one pass a minute; every function ships off\n",
		);
		expect(c.said).not.toContain(phone);
		expect(c.said).not.toMatch(/Pat|reviews\.example|\+1\d{10}/);
		expect(c.released).toBe(1);
	});
});

describe("one clock, and who may be it", () => {
	// Catches: a row written, or a pass run, before the lock is had.
	test("a second clock does nothing at all", async () => {
		w = await reviewWorld();
		await dueJob(w);
		await on(w, 3);
		const c = ctx(w, { lock: async () => undefined });
		expect(await runClockCommand([], c)).toBe(1);
		expect(c.said).toBe(
			"clock: another clock is already running on this database; this one stops\n",
		);
		expect(await queue(w)).toEqual([]);
		expect(await outbox(w)).toEqual([]);
		expect(await beat()).toBeNull();
	});

	test("a lost lock exits and lets go, without a pass", async () => {
		w = await reviewWorld();
		await dueJob(w);
		await on(w, 3);
		const c = ctx(w, { held: async () => false });
		expect(await runClockCommand([], c)).toBe(1);
		expect(c.released).toBe(1);
		expect(c.said).toContain(
			"clock: the lock session was lost; stopping. Start it again with pnpm clock\n",
		);
		expect(await outbox(w)).toEqual([]);
	});

	// Catches: a clock on the public role that works through the queue and can never say it ran.
	test("a role that may not record the clock is refused before any pass", async () => {
		w = await reviewWorld();
		await dueJob(w);
		await on(w, 3);
		await rename("process_heartbeats", "gone");
		const c = ctx(w);
		expect(await runClockCommand([], c)).toBe(1);
		expect(c.said).toBe(
			"clock: refusing to start: this database role may not record the clock's run; connect as the office role\n",
		);
		expect(await queue(w)).toEqual([]);
		expect(c.released).toBe(1);
	});

	test.each([[["--now"]], [["now"]], [["--help", "x"]]])(
		"an argument is a usage error (%j)",
		async (argv) => {
			w = await reviewWorld();
			const c = ctx(w);
			expect(await runClockCommand(argv, c)).toBe(2);
			expect(c.said).toContain("usage: pnpm clock");
			expect(c.asked).toBe(0);
			expect(await beat()).toBeNull();
		},
	);
});

describe("stopping", () => {
	// Catches: the lock let go, or the database closed, under a pass (a second clock would start in
	// the middle of it), and a signal that ends it with an error's exit.
	test("a signal in the middle of a pass: it is finished and recorded, then the lock is let go", async () => {
		w = await reviewWorld();
		await dueJob(w);
		await on(w, 3);
		const { wait, stopped, stop } = stoppableWait();
		let open: () => void = () => undefined;
		const gate = new Promise<void>((done) => {
			open = done;
		});
		let begun: () => void = () => undefined;
		const started = new Promise<void>((done) => {
			begun = done;
		});
		const c = ctx(w, {
			wait,
			stopped,
			pass: async () => {
				begun();
				await gate;
				return runFollowUps(w.deps, { now: w.now() });
			},
		});
		const running = runClockCommand([], c);
		await Promise.race([started, running]); // a command that refused would never begin one
		stop();
		await new Promise((done) => setImmediate(done));
		expect(c.released).toBe(0);
		expect(await beat()).toMatchObject({ last_ok_at: null });
		open();
		expect(await running).toBe(0);
		expect(c.released).toBe(1);
		expect(await outbox(w)).toHaveLength(1);
		expect(await beat()).toMatchObject({ last_ok_at: w.now() });
	});

	test("a signal in a wait ends it at once, exit 0", async () => {
		w = await reviewWorld();
		const { wait, stopped, stop } = stoppableWait();
		const waits: number[] = [];
		const c = ctx(w, {
			stopped,
			wait: (ms) => {
				waits.push(ms);
				setImmediate(stop);
				return wait(ms);
			},
		});
		expect(await runClockCommand([], c)).toBe(0);
		expect(waits).toEqual([60_000]);
		expect(c.released).toBe(1);
	});

	test("the lock is let go when something unforeseen ends the command", async () => {
		w = await reviewWorld();
		const c = ctx(w, {
			wait: () => Promise.reject(new Error("unforeseen")),
		});
		await expect(runClockCommand([], c)).rejects.toThrow("unforeseen");
		expect(c.released).toBe(1);
	});
});

describe("the command", () => {
	test("is in package.json", () => {
		const { scripts } = JSON.parse(readFileSync("package.json", "utf8")) as {
			scripts: Record<string, string>;
		};
		expect(scripts.clock).toBe("tsx src/cli/clock.ts");
	});

	// Two processes cannot share the embedded database. Catches: PGlite opened beside the brain's.
	test("without DATABASE_URL: one line, exit 1, nothing opened", () => {
		const r = runCli("src/cli/clock.ts", {});
		expect(r.signal, r.stderr).toBeNull();
		expect(r.stderr).toBe(
			"clock: DATABASE_URL is required: two processes cannot share the embedded database\n",
		);
		expect(r.stdout).toBe("");
		expect(r.status).toBe(1);
	});

	// Catches: a clock that migrates (the office role may not), or a host in what it prints.
	test("a database that is not there: exit 1, no host, no address", () => {
		const r = runCli("src/cli/clock.ts", {
			DATABASE_URL: "postgres://nobody@127.0.0.1:1/nowhere-marker",
			DATABASE_MIGRATE: "auto",
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/^clock: failed: \w+ \(connect_failed\)$/m);
		expect(r.stderr + r.stdout).not.toMatch(
			/127\.0\.0\.1|nowhere-marker|nobody/,
		);
	});
});
