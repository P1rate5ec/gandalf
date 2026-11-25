// F-02, Task 6: the real process, `tsx src/cli/clock.ts`, on a real server as the office role: it
// starts, records a run, refuses a second one, finishes on a signal, and prints no address. No
// function is on, so nothing is queued.
import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { FOLLOW_UP_CLOCK_LOCK } from "../../src/db/session_lock.js";
import { REPO_ROOT } from "../integration/cli/run_cli.js";
import { killHolder, scratchWith, urlOf } from "./clock_support.js";
import type { ScratchPg } from "./support.js";

let office: ScratchPg;
let runtime: ScratchPg;
const children: ChildProcess[] = [];
beforeAll(async () => {
	office = await scratchWith("office");
	runtime = await scratchWith("public");
});
afterAll(async () => {
	for (const child of children) child.kill("SIGKILL");
	await office?.drop();
	await runtime?.drop();
});

function clock(scratch: ScratchPg) {
	const child = spawn(
		process.execPath,
		[
			"--import",
			import.meta.resolve("tsx"),
			join(REPO_ROOT, "src/cli/clock.ts"),
		],
		{
			cwd: REPO_ROOT,
			env: {
				PATH: process.env.PATH ?? "",
				HOME: process.env.HOME ?? "",
				// Not "off" on purpose: the clock never migrates, whatever the environment says. The
				// office role could not.
				DATABASE_MIGRATE: "auto",
				DATABASE_URL: urlOf(scratch, "runtime"),
			},
		},
	);
	children.push(child);
	let said = "";
	const ended = new Promise<number | null>((done) =>
		child.once("exit", (code) => done(code)),
	);
	child.stdout?.on("data", (d) => {
		said += String(d);
	});
	child.stderr?.on("data", (d) => {
		said += String(d);
	});
	return { child, ended, said: () => said };
}
const beat = async (scratch: ScratchPg) =>
	(
		await scratch.admin(
			"select last_ok_at, last_error_kind from process_heartbeats where name = 'follow_up_clock'",
		)
	)[0];
async function until(
	done: () => Promise<boolean> | boolean,
	what: () => string,
	one?: { child: ChildProcess },
): Promise<void> {
	const end = Date.now() + 60_000; // a hang guard only
	while (!(await done())) {
		if (Date.now() > end || (one?.child.exitCode ?? null) !== null)
			throw new Error(`never: ${what()}`);
		await new Promise((next) => setTimeout(next, 50));
	}
}

test("it starts, records a run, refuses a second clock, and ends well on a signal", async () => {
	const first = clock(office);
	await until(
		async () => (await beat(office))?.last_ok_at != null,
		() => `a good run; it said: ${first.said()}`,
		first,
	);
	expect(first.said()).toContain(
		"clock: running, one pass a minute; every function ships off\n",
	);
	const second = clock(office);
	expect(await second.ended).toBe(1);
	expect(second.said()).toBe(
		"clock: another clock is already running on this database; this one stops\n",
	);
	first.child.kill("SIGTERM");
	expect(await first.ended).toBe(0);
	expect(first.said()).not.toContain("127.0.0.1");
	// The lock went with it, and an empty pass left no audit row.
	const third = clock(office);
	await until(
		() => third.said().includes("clock: running"),
		() => `a third; it said: ${third.said()}`,
		third,
	);
	third.child.kill("SIGINT");
	expect(await third.ended).toBe(0);
	expect(
		await office.admin(
			"select 1 from audit_events where action = 'follow_up_run'",
		),
	).toEqual([]);
});

// The session is ended while the process waits its minute. That it stops within the minute is the
// loop's (tests/unit/follow_ups/clock_loop.test.ts); here: it outlives the loss without a crash, and
// a signal still ends it, not with an error's stack.
test("its lock session ended under it: no crash, no stack, and it still ends on a signal", async () => {
	const one = clock(office);
	await until(
		() => one.said().includes("clock: running"),
		() => one.said(),
		one,
	);
	await until(
		async () =>
			(await killHolder(office, FOLLOW_UP_CLOCK_LOCK.namespace)) === 1,
		() => "a holder",
	);
	one.child.kill("SIGTERM");
	expect([0, 1]).toContain(await one.ended);
	expect(one.said()).not.toMatch(/^\s+at |127\.0\.0\.1|terminat/m);
});

test("on the public role it refuses, in words", async () => {
	const one = clock(runtime);
	expect(await one.ended).toBe(1);
	expect(one.said()).toBe(
		"clock: refusing to start: this database role may not record the clock's run; connect as the office role\n",
	);
	expect(await beat(runtime)).toBeUndefined();
});
