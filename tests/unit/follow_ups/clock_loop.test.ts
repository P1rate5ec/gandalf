// F-02, Task 5: the clock's loop over fakes. No real wait: a wait is a number in a list.
import { describe, expect, test } from "vitest";
import { DatabaseUnavailableError } from "../../../src/db/client.js";
import {
	type ClockPorts,
	MAX_AGAIN,
	MAX_BACKOFF_MS,
	PASS_EVERY_MS,
	runClock,
} from "../../../src/services/follow_ups/clock_loop.js";
import type { RunReport } from "../../../src/services/follow_ups/run.js";

type Step = "ok" | "more" | "unreadable" | Error;
const TOTALS: RunReport["totals"] = {
	queued: 0,
	sent: 0,
	rescheduled: 0,
	skipped: 0,
	awaiting_approval: 0,
	failed: 0,
	dead: 0,
	reconciled: 0,
	errors: 0,
};
const report = (step: "ok" | "more" | "unreadable"): RunReport => ({
	simulated: true,
	switches_readable: step !== "unreadable",
	triggers_on: [],
	blocked: [],
	totals: { ...TOTALS },
	// An unreadable pass that also says "more": it is a failed pass first.
	more: step !== "ok",
});
const DB = () => new DatabaseUnavailableError("statement_timeout");
const SECRET = () => new TypeError("secret +14165550123");

interface World {
	ports: ClockPorts;
	passes: number;
	held: number;
	waits: number[];
	beats: unknown[];
	lines: string[];
	/** What happened, in order. */
	order: string[];
}
function world(script: readonly Step[], over: Partial<ClockPorts> = {}): World {
	const w: World = {
		passes: 0,
		held: 0,
		waits: [],
		beats: [],
		lines: [],
		order: [],
		ports: {
			pass: async () => {
				w.order.push("pass");
				const step = script[w.passes++];
				if (step === undefined) throw new Error("the script is used up");
				if (step instanceof Error) throw step;
				return report(step);
			},
			held: async () => {
				w.order.push("held");
				w.held++;
				return true;
			},
			beat: async (result) => {
				w.order.push("beat");
				w.beats.push(result);
			},
			wait: async (ms) => {
				w.order.push("wait");
				w.waits.push(ms / 1000);
				return w.passes < script.length;
			},
			stopped: () => false,
			log: (line) => {
				w.lines.push(line);
			},
			...over,
		},
	};
	return w;
}
const times = <T>(n: number, one: T): T[] =>
	Array.from({ length: n }, () => one);

test("the limits are the design's", () => {
	expect([PASS_EVERY_MS, MAX_BACKOFF_MS, MAX_AGAIN]).toEqual([
		60_000, 600_000, 10,
	]);
});

describe("passes and waits", () => {
	test.each<[string, Step[], number[]]>([
		["one a minute", ["ok", "ok", "ok"], [60, 60, 60]],
		["more runs again at once, ten times", times(11, "more"), [60]],
		["and ten times again after the wait", times(22, "more"), [60, 60]],
		["more, then no more", ["more", "more", "ok", "ok"], [60, 60]],
		[
			"the tenth again-pass may be the last",
			[...times(10, "more" as Step), "ok", "ok"],
			[60, 60],
		],
		[
			"a failure doubles the wait up to ten minutes; one good pass resets it",
			[DB(), "unreadable", SECRET(), DB(), DB(), DB(), "ok", DB()],
			[60, 120, 240, 480, 600, 600, 60, 60],
		],
		[
			"a failed again-pass is not run again at once",
			["more", "unreadable"],
			[60],
		],
		["nor is one that threw", ["more", DB(), DB()], [60, 120]],
		// Catches a reset only at a pass that needed no second one.
		[
			"a good pass that says more resets it too",
			[DB(), DB(), "more", "ok", DB()],
			[60, 120, 60, 60],
		],
	])("%s", async (_name, script, waits) => {
		const w = world(script);
		expect(await runClock(w.ports)).toBe("stopped");
		expect(w.passes).toBe(script.length);
		expect(w.waits).toEqual(waits);
		// Review Focus 2: before every pass, the again-passes included; and a beat after every one.
		expect(w.held).toBe(script.length);
		expect(w.beats).toHaveLength(script.length);
		expect(w.order.filter((one) => one !== "wait")).toEqual(
			script.flatMap(() => ["held", "pass", "beat"]),
		);
	});

	test("a good and empty pass says nothing; the beats are good", async () => {
		const w = world(["ok", "ok", "ok"]);
		await runClock(w.ports);
		expect(w.beats).toEqual(times(3, { ok: true }));
		expect(w.lines).toEqual([]);
	});

	test("a good pass that did something says its totals that are not zero, and no other", async () => {
		const w = world([]);
		let n = 0;
		const ports = {
			...w.ports,
			pass: async () => ({
				...report("ok"),
				totals: { ...TOTALS, queued: 3, sent: 2 },
			}),
			wait: async () => ++n < 1,
		};
		expect(await runClock(ports)).toBe("stopped");
		expect(w.lines).toHaveLength(1);
		expect(w.lines[0]).toMatch(/^clock: .*queued\D{1,3}3\b.*sent\D{1,3}2\b/);
		expect(w.lines[0]).not.toMatch(/skipped|failed|dead|errors|\b0\b/);
	});
});

describe("failed passes", () => {
	// Catches: a message, a number or SQL in the log; a kind that is not the pass's; a process that stops.
	test("are said by kind, with the wait, and recorded by kind", async () => {
		const w = world([DB(), "unreadable", SECRET(), "ok"]);
		expect(await runClock(w.ports)).toBe("stopped");
		expect(w.lines).toEqual([
			"clock: pass failed (database: DatabaseUnavailableError (statement_timeout)); next in 60 s",
			"clock: pass failed (switches_unreadable); next in 120 s",
			"clock: pass failed (unexpected: TypeError); next in 240 s",
		]);
		expect(w.beats).toEqual([
			{ ok: false, kind: "database" },
			{ ok: false, kind: "switches_unreadable" },
			{ ok: false, kind: "unexpected" },
			{ ok: true },
		]);
	});

	test("nothing that is not an Error stops it or is printed", async () => {
		const w = world([]);
		let n = 0;
		await runClock({
			...w.ports,
			pass: () => Promise.reject("secret +14165550123"),
			wait: async () => ++n < 2,
		});
		expect(w.lines).toHaveLength(2);
		expect(w.lines.join()).not.toContain("secret");
		expect(w.beats).toEqual(times(2, { ok: false, kind: "unexpected" }));
	});

	// Review Focus 5.
	test("a beat that throws is said and changes nothing: not the pass, the wait or the next one", async () => {
		const w = world(["ok", "ok"], {
			beat: () => Promise.reject(new Error("secret +14165550123")),
		});
		expect(await runClock(w.ports)).toBe("stopped");
		expect(w.passes).toBe(2);
		expect(w.waits).toEqual([60, 60]);
		expect(w.lines).toEqual(times(2, "clock: heartbeat_failed"));
	});

	test("a beat that throws after a failed pass leaves the back-off as it is", async () => {
		const w = world([DB(), DB(), "more", "ok"], {
			beat: () => Promise.reject(new Error("no")),
		});
		expect(await runClock(w.ports)).toBe("stopped");
		expect(w.waits).toEqual([60, 120, 60]);
	});
});

describe("the lock", () => {
	// Review Focus 2. Catches: the lock asked for once, at the start.
	const answers = (...list: (boolean | Error)[]) => {
		let n = 0;
		return async () => {
			const answer = list[Math.min(n++, list.length - 1)];
			if (answer instanceof Error) throw answer;
			return answer ?? false;
		};
	};
	test.each<[string, Step[], () => Promise<boolean>, number, number[]]>([
		["not held at the start", ["ok"], answers(false), 0, []],
		["not known at the start", ["ok"], answers(DB()), 0, []],
		["lost before an again-pass", ["more", "ok"], answers(true, false), 1, []],
		["lost in the wait", ["ok", "ok"], answers(true, false), 1, [60]],
		["not known after a wait", ["ok", "ok"], answers(true, DB()), 1, [60]],
		// C1: the database went away, the session with it. Loss wins over "never stops".
		["lost with the database", [DB(), DB()], answers(true, false), 1, [60]],
	])("%s: lock_lost", async (_name, script, held, passes, waits) => {
		const w = world(script, { held });
		expect(await runClock(w.ports)).toBe("lock_lost");
		expect(w.passes).toBe(passes);
		expect(w.waits).toEqual(waits);
		// The clock that lost the lock says nothing more for the row: another may hold it now.
		expect(w.beats).toHaveLength(passes);
	});

	// The lock is lost while a pass is under way: that pass is finished, its beat is written, and
	// no other is begun.
	test("lost in the middle of a pass: that one is finished and no other begins", async () => {
		let mine = true;
		const w = world(["more", "more"], { held: async () => mine });
		const { pass } = w.ports;
		const ports = {
			...w.ports,
			pass: async () => {
				const done = await pass();
				mine = false;
				return done;
			},
		};
		expect(await runClock(ports)).toBe("lock_lost");
		expect(w.passes).toBe(1);
		expect(w.beats).toEqual([{ ok: true }]);
	});
});

describe("stopping", () => {
	test("between again-passes", async () => {
		const w = world(["more", "more"]);
		const ports = { ...w.ports, stopped: () => w.passes >= 1 };
		expect(await runClock(ports)).toBe("stopped");
		expect(w.passes).toBe(1);
		expect(w.waits).toEqual([]);
		expect(w.beats).toEqual([{ ok: true }]);
	});

	test("before the first pass: none is begun", async () => {
		const w = world(["ok"], { stopped: () => true, wait: async () => false });
		expect(await runClock(w.ports)).toBe("stopped");
		expect(w.passes).toBe(0);
	});

	// A signal in the middle of a pass. Catches: a pass cut off, or a beat that is not written.
	test("in the middle of a pass: it is finished and recorded first", async () => {
		const w = world(["ok", "ok"]);
		let stop = false;
		let open: () => void = () => undefined;
		const gate = new Promise<void>((done) => {
			open = done;
		});
		const running = runClock({
			...w.ports,
			pass: async () => {
				w.passes++;
				await gate;
				return report("ok");
			},
			stopped: () => stop,
			wait: async () => !stop,
		});
		await Promise.resolve();
		stop = true;
		let ended = false;
		void running.then(() => {
			ended = true;
		});
		await new Promise((done) => setImmediate(done));
		expect(ended).toBe(false);
		expect(w.beats).toEqual([]);
		open();
		expect(await running).toBe("stopped");
		expect(w.passes).toBe(1);
		expect(w.beats).toEqual([{ ok: true }]);
	});

	// A pass longer than 60 s. Catches a loop on an interval: two passes of one clock at once.
	test("a pass as long as it likes: no other begins, and the minute is counted from its end", async () => {
		const w = world(["ok", "ok"]);
		let under = 0;
		let most = 0;
		const gates: (() => void)[] = [];
		const running = runClock({
			...w.ports,
			pass: async () => {
				const step = w.ports.pass();
				most = Math.max(most, ++under);
				await new Promise<void>((done) => gates.push(done));
				under--;
				return step;
			},
		});
		for (let i = 0; i < 2; i++) {
			while (gates.length === 0) await new Promise((d) => setImmediate(d));
			expect(w.waits).toEqual(times(i, 60));
			gates.shift()?.();
		}
		expect(await running).toBe("stopped");
		expect(most).toBe(1);
		expect(w.waits).toEqual([60, 60]);
	});
});

/*
 * Fix round 1, F8. The design's "good pass" is what the page's "Last ran ..." rests on: a pass that
 * carried out nothing and threw on every row it took is not one. Without this the page says "Last
 * ran less than a minute ago" while no follow-up at all goes out.
 */
describe("a pass in which every row it took threw", () => {
	const passOf = (
		totals: Partial<RunReport["totals"]>,
		more = false,
	): Partial<ClockPorts> => ({
		pass: async () => ({
			...report("ok"),
			totals: { ...TOTALS, ...totals },
			more,
		}),
	});
	// Catches: only a pass that throws as a whole counted as bad. Queued in the same pass or not.
	test.each<[string, Partial<RunReport["totals"]>]>([
		["200 rows", { errors: 200 }],
		["one row", { errors: 1 }],
		["queued by the same pass", { queued: 3, errors: 3 }],
	])("%s: not a good pass, and said", async (_name, totals) => {
		const w = world([], passOf(totals));
		await runClock(w.ports);
		expect(w.beats).toEqual([{ ok: false, kind: "unexpected" }]);
		expect(w.lines.join("\n")).toMatch(/pass failed \(unexpected/);
		expect(w.lines.join("\n")).toContain(`errors ${totals.errors}`);
	});

	// Catches: run again at once ten times over a fault that will not go away.
	test("with more to do it waits as after a failed pass", async () => {
		let n = 0;
		const w = world([], {
			...passOf({ errors: 200 }, true),
			wait: async (ms) => {
				w.waits.push(ms / 1000);
				return ++n < 3;
			},
		});
		await runClock(w.ports);
		expect(w.waits).toEqual([60, 120, 240]);
	});

	// Catches: one poisoned row that slows every other person's follow-up down.
	test.each(
		Object.keys(TOTALS).filter(
			(name) => name !== "errors" && name !== "queued",
		),
	)("one row ended %s beside the errors: a good pass", async (name) => {
		const w = world([], passOf({ [name]: 1, errors: 5 }));
		await runClock(w.ports);
		expect(w.beats).toEqual([{ ok: true }]);
		expect(w.waits).toEqual([60]);
	});

	test("nothing taken and only queued: a good pass", async () => {
		const w = world([], passOf({ queued: 2 }));
		await runClock(w.ports);
		expect(w.beats).toEqual([{ ok: true }]);
	});
});
