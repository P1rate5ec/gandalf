// D-030 CAP-4: the first time a cap trips in a window, the owner gets exactly one task saying
// which cap tripped (shared, withheld or per-number), with no caller's number in it. Further
// trips of the same cap in the same window add no task; a different cap adds its own; the
// next window starts fresh; concurrent trips still make exactly one task.
//
// The window is the caps' own: the rolling 24 hours, UTC (src/services/spend_caps.ts). A cap
// raises a task when no task for that cap was raised in the 24 hours before this call's start,
// so a trip exactly 24 hours after the last task raises a new one and a trip 1 ms earlier
// does not; a UTC calendar-day reset would raise one at midnight and fails here.
//
// In these tests the callers never speak, and a silent call (model path or capped) raises no
// task of its own (w1_spend_caps.test.ts), so every task row is an owner alert, except where a
// test says otherwise.
import { afterEach, describe, expect, test } from "vitest";
import { collect, said } from "./support.js";
import {
	type CapHarness,
	type CapWord,
	capsNamedBy,
	DAY_MS,
	identified,
	openCapHarness,
	type Path,
	pathOf,
} from "./w2_r3_caps_support.js";

let h: CapHarness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

const LIMITS = (withheld: number, shared: number, perNumber: number) => ({
	limits: {
		max_withheld_calls_per_day: withheld,
		max_calls_per_day: shared,
		max_calls_per_number_per_day: perNumber,
	},
});

async function paths(
	harness: CapHarness,
	froms: (string | null)[],
): Promise<Path[]> {
	const out: Path[] = [];
	for (const from of froms) out.push(await harness.greetAndHangUp(from));
	return out;
}

/** The cap each task's title names, in creation order; a title naming none or two fails. */
async function alerts(harness: CapHarness): Promise<CapWord[]> {
	await harness.drainAlerts(); // round 3: end() no longer waits for the alert
	const rows = await harness.tasks();
	return rows.map((row) => {
		const named = capsNamedBy(row.title);
		expect(named, `task title "${row.title}"`).toHaveLength(1);
		return named[0] as CapWord;
	});
}

/** No caller's number in any task's title or body: E.164, national digits, or the local part. */
async function expectNoNumbers(
	harness: CapHarness,
	numbers: string[],
): Promise<void> {
	await harness.drainAlerts(); // round 3: end() no longer waits for the alert
	for (const row of await harness.tasks()) {
		const text = `${row.title}\n${row.body ?? ""}`;
		for (const e164 of numbers) {
			const digits = e164.replace(/\D/g, "");
			for (const fragment of [e164, digits, digits.slice(1), digits.slice(-7)])
				expect(text, row.title).not.toContain(fragment);
		}
	}
}

describe("CAP-4 one owner task the first time a cap trips in a window", () => {
	test("CAP-4 the withheld bucket's first trip raises exactly one task naming it; further trips in the window add none", async () => {
		h = await openCapHarness({ config: LIMITS(2, 50, 20) });
		expect(await paths(h, [null, null])).toEqual(["model", "model"]);
		await h.drainAlerts(); // round 3
		expect(await h.tasks()).toEqual([]);
		expect(await paths(h, [null])).toEqual(["capped"]);
		expect(await alerts(h)).toEqual(["withheld"]);
		h.services.clock.advance(3_600_000);
		expect(await paths(h, [null, null, null])).toEqual([
			"capped",
			"capped",
			"capped",
		]);
		expect(await alerts(h)).toEqual(["withheld"]);
		await h.drainAlerts(); // round 3
		const [alert] = await h.tasks();
		expect(alert?.status).toBe("open");
	});

	test("CAP-4 the shared cap and the per-number cap each raise their own one task, and no task carries a caller's number", async () => {
		h = await openCapHarness({ config: LIMITS(1, 4, 2) });
		const repeat = identified(31);
		// Per-number first: two calls from one number, then the third from it trips.
		expect(await paths(h, [repeat, repeat, repeat])).toEqual([
			"model",
			"model",
			"capped",
		]);
		expect(await alerts(h)).toEqual(["per_number"]);
		expect(await paths(h, [repeat])).toEqual(["capped"]);
		expect(await alerts(h)).toEqual(["per_number"]);
		// The shared cap of 4 is now full (four calls with caller IDs in the window).
		expect(await paths(h, [identified(32), identified(33)])).toEqual([
			"capped",
			"capped",
		]);
		expect(await alerts(h)).toEqual(["per_number", "shared"]);
		// Withheld trips its own.
		expect(await paths(h, [null, null, null])).toEqual([
			"model",
			"capped",
			"capped",
		]);
		expect(await alerts(h)).toEqual(["per_number", "shared", "withheld"]);
		await expectNoNumbers(h, [repeat, identified(32), identified(33)]);
		expect(h.scripted.requests).toHaveLength(0);
	});

	test("CAP-4 the window is the rolling 24 hours: no second task 1 ms before 24 hours after the first, a new one at exactly 24 hours", async () => {
		h = await openCapHarness({ config: LIMITS(1, 50, 20) });
		expect(await paths(h, [null])).toEqual(["model"]);
		h.services.clock.advance(1_000);
		// The first trip, at START + 1 s.
		expect(await paths(h, [null])).toEqual(["capped"]);
		expect(await alerts(h)).toEqual(["withheld"]);
		// START + 1 s + 24 h - 1 ms: another UTC day, the same window.
		h.services.clock.advance(DAY_MS - 1);
		expect(await paths(h, [null])).toEqual(["capped"]);
		expect(await alerts(h)).toEqual(["withheld"]);
		// Exactly 24 hours after the first task: a new window, a new task.
		h.services.clock.advance(1);
		expect(await paths(h, [null])).toEqual(["capped"]);
		expect(await alerts(h)).toEqual(["withheld", "withheld"]);
		h.services.clock.advance(60_000);
		expect(await paths(h, [null])).toEqual(["capped"]);
		expect(await alerts(h)).toEqual(["withheld", "withheld"]);
	});

	test("CAP-4 after a quiet day the cap trips again and the owner is told again", async () => {
		// No new key: fails today on the missing task, not on the configuration.
		h = await openCapHarness({ config: { limits: { max_calls_per_day: 2 } } });
		expect(
			await paths(h, [identified(41), identified(42), identified(43)]),
		).toEqual(["model", "model", "capped"]);
		expect(await alerts(h)).toEqual(["shared"]);
		h.services.clock.advance(DAY_MS + 60_000);
		expect(
			await paths(h, [identified(44), identified(45), identified(46)]),
		).toEqual(["model", "model", "capped"]);
		expect(await alerts(h)).toEqual(["shared", "shared"]);
	});

	test("CAP-4 concurrent calls tripping the cap at once still produce exactly one task", async () => {
		h = await openCapHarness({ config: LIMITS(2, 50, 20) });
		expect(await paths(h, [null, null])).toEqual(["model", "model"]);
		const harness = h;
		const got = await Promise.all(
			Array.from({ length: 6 }, async () => {
				const session = harness.call(null);
				const path = pathOf(said(await collect(session.greet())));
				await session.end("caller_hangup");
				return path;
			}),
		);
		expect(got).toEqual(Array(6).fill("capped"));
		expect(await alerts(h)).toEqual(["withheld"]);
	});

	test("CAP-4 two caps tripping at once from concurrent calls produce exactly one task each", async () => {
		h = await openCapHarness({ config: LIMITS(1, 1, 20) });
		expect(await paths(h, [null, identified(51)])).toEqual(["model", "model"]);
		const harness = h;
		const froms: (string | null)[] = [];
		for (let i = 0; i < 4; i++) froms.push(null, identified(52 + i));
		const got = await Promise.all(
			froms.map(async (from) => {
				const session = harness.call(from);
				const path = pathOf(said(await collect(session.greet())));
				await session.end("caller_hangup");
				return path;
			}),
		);
		expect(got).toEqual(Array(8).fill("capped"));
		expect((await alerts(h)).sort()).toEqual(["shared", "withheld"]);
	});

	test("CAP-4 the tripping caller who leaves a name still gets their own callback task besides the alert", async () => {
		h = await openCapHarness({ config: LIMITS(1, 50, 20) });
		expect(await paths(h, [null])).toEqual(["model"]);
		const { session, path } = await h.greet(null);
		expect(path).toBe("capped");
		await collect(session.handleInput({ kind: "speech", text: "Ana Lima" }));
		await session.end("caller_hangup");
		await h.drainAlerts(); // round 3: end() no longer waits for the alert
		const rows = await h.tasks();
		const callback = rows.filter(
			(t) =>
				t.callId === session.callId &&
				t.title === "Callback requested (assistant fallback)",
		);
		expect(callback).toHaveLength(1);
		const others = rows.filter((t) => !callback.includes(t));
		expect(others.map((t) => capsNamedBy(t.title))).toEqual([["withheld"]]);
	});

	test("CAP-4 ruling 2026-11-16 (a): a failed cap check raises no owner task; it stays a logged, audited event (a regression pin today, when no alert exists)", async () => {
		// No new key, so this runs today; it fails an implementation that alerts on check_failed.
		h = await openCapHarness({ config: { limits: { max_calls_per_day: 5 } } });
		h.db.beforeStatement = (s) => {
			if (/count\(/i.test(s.sql) && /"calls"/.test(s.sql))
				throw new TypeError("cap count exploded");
		};
		const got = [
			await h.greetAndHangUp(null),
			await h.greetAndHangUp(identified(61)),
			await h.greetAndHangUp(identified(61)),
		];
		h.db.beforeStatement = null;
		expect(got).toEqual(["capped", "capped", "capped"]);
		expect(
			(await h.audits()).filter((a) => a.action === "spend_cap_check_failed"),
		).toHaveLength(3);
		await h.drainAlerts(); // round 3
		expect(await h.tasks()).toEqual([]);
	});

	test("CAP-4 ruling 2026-11-16 (b): simulated calls use up no real caller's bucket (D-041, as today), and a simulated call that trips a cap raises no owner task", async () => {
		h = await openCapHarness({ config: LIMITS(2, 2, 2) });
		const simulated = { simulated: true };
		// Simulated calls of every kind, beyond every cap: none of them is counted.
		for (const from of [
			null,
			null,
			null,
			identified(71),
			identified(71),
			identified(71),
			identified(72),
		])
			expect(await h.greetAndHangUp(from, simulated)).toBe("model");
		expect(
			await paths(h, [null, null, identified(71), identified(72)]),
		).toEqual(["model", "model", "model", "model"]);
		await h.drainAlerts(); // round 3
		expect(await h.tasks()).toEqual([]);
		// Real calls have filled the withheld bucket (2) and the shared cap (2): the check still
		// runs for a simulated call, which is capped, but tells the owner nothing.
		expect(await h.greetAndHangUp(null, simulated)).toBe("capped");
		expect(await h.greetAndHangUp(identified(73), simulated)).toBe("capped");
		await h.drainAlerts(); // round 3
		expect(await h.tasks()).toEqual([]);
		// A real call tripping the same caps still raises its tasks.
		expect(await paths(h, [null, identified(74)])).toEqual([
			"capped",
			"capped",
		]);
		expect((await alerts(h)).sort()).toEqual(["shared", "withheld"]);
	});
});
