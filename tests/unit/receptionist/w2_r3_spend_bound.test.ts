// D-030 CAP-3 and CAP-6 (run-time half): the two caps together bound the spend, a capped
// call is still answered and can still leave a callback request, and counting fails closed.
//
// "A day" in this code is the rolling 24 hours before the call's start, in UTC: a call counts
// the other real calls with started_at in (start - 24 h, start] (src/services/spend_caps.ts,
// SPEND_CAP_WINDOW_MS). Every real call counts toward its own bucket whether or not it was
// itself capped, as the shared and per-number caps already do (w1_spend_caps.test.ts pins
// calls_from_number 3 and calls_total 2..7 after capped calls).
import { afterEach, describe, expect, test } from "vitest";
import type { BusinessConfig } from "../../../src/config/business.js";
import { DependencyUnavailableError } from "../../../src/receptionist/dependency_error.js";
import { LINES } from "../../../src/receptionist/lines.js";
import { collect, said } from "./support.js";
import {
	type CapHarness,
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

const BOTH = (withheld: number, shared: number) => ({
	limits: {
		max_withheld_calls_per_day: withheld,
		max_calls_per_day: shared,
		max_calls_per_number_per_day: 20,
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

describe("CAP-3 the two caps together bound the spend", () => {
	test("CAP-3 interleaved withheld and identified calls: exactly withheld + shared calls reach the model, every other call is answered on the fallback", async () => {
		h = await openCapHarness({ config: BOTH(2, 3) });
		const froms: (string | null)[] = [];
		for (let i = 0; i < 7; i++) froms.push(null, identified(10 + i));
		const got = await paths(h, froms);
		expect(got.filter((p) => p === "other")).toEqual([]);
		expect(got.filter((p) => p === "model")).toHaveLength(5);
		// Bucket by bucket: the first two withheld and the first three identified.
		expect(got.filter((_, i) => i % 2 === 0)).toEqual([
			"model",
			"model",
			"capped",
			"capped",
			"capped",
			"capped",
			"capped",
		]);
		expect(got.filter((_, i) => i % 2 === 1)).toEqual([
			"model",
			"model",
			"model",
			"capped",
			"capped",
			"capped",
			"capped",
		]);
		expect(h.scripted.requests).toHaveLength(0);
	});

	test("CAP-3 a capped withheld caller is answered and can still leave a callback request (never silence, never a dropped lead)", async () => {
		h = await openCapHarness({ config: BOTH(1, 50) });
		expect(await paths(h, [null])).toEqual(["model"]);
		const { session, path } = await h.greet(null);
		expect(path).toBe("capped");
		expect(
			said(
				await collect(
					session.handleInput({ kind: "speech", text: "Ana Lima" }),
				),
			),
		).toEqual([LINES.fallback_ask_number]);
		await session.end("caller_hangup");
		const callbacks = (await h.tasks()).filter(
			(t) => t.kind === "callback" && t.callId === session.callId,
		);
		expect(callbacks).toHaveLength(1);
		expect(callbacks[0]?.body).toContain("(call limit reached)");
		expect(h.scripted.requests).toHaveLength(0);
	});

	test("CAP-3 under concurrent starts the model-path calls never exceed withheld + shared", async () => {
		h = await openCapHarness({ config: BOTH(2, 3) });
		const harness = h;
		const froms: (string | null)[] = [];
		for (let i = 0; i < 8; i++) froms.push(null, identified(20 + i));
		const got = await Promise.all(
			froms.map(async (from) => {
				const session = harness.call(from);
				return pathOf(said(await collect(session.greet())));
			}),
		);
		expect(got.filter((p) => p === "other")).toEqual([]);
		expect(
			got.filter((p, i) => p === "model" && i % 2 === 0).length,
		).toBeLessThanOrEqual(2);
		expect(
			got.filter((p, i) => p === "model" && i % 2 === 1).length,
		).toBeLessThanOrEqual(3);
		expect(h.scripted.requests).toHaveLength(0);
	});

	test("CAP-3 a capped withheld call still counts in its own bucket (the bucket does not refill while a flood goes on)", async () => {
		h = await openCapHarness({ config: BOTH(1, 50) });
		expect(await paths(h, [null])).toEqual(["model"]);
		h.services.clock.advance(60_000);
		expect(await paths(h, [null])).toEqual(["capped"]);
		// The first (model-path) call has left the window; the capped one has not.
		h.services.clock.advance(DAY_MS - 60_000);
		expect(await paths(h, [null])).toEqual(["capped"]);
	});
});

describe("CAP-3 window edges: the rolling 24 hours before the call, UTC", () => {
	test("CAP-3 withheld bucket: a call 1 ms inside the 24 hours still counts", async () => {
		h = await openCapHarness({ config: BOTH(2, 50) });
		expect(await paths(h, [null])).toEqual(["model"]);
		h.services.clock.advance(60_000);
		expect(await paths(h, [null])).toEqual(["model"]);
		h.services.clock.advance(DAY_MS - 60_000 - 1);
		expect(await paths(h, [null])).toEqual(["capped"]);
	});

	test("CAP-3 withheld bucket: a call exactly 24 hours later no longer counts", async () => {
		h = await openCapHarness({ config: BOTH(2, 50) });
		expect(await paths(h, [null])).toEqual(["model"]);
		h.services.clock.advance(60_000);
		expect(await paths(h, [null])).toEqual(["model"]);
		h.services.clock.advance(DAY_MS - 60_000);
		expect(await paths(h, [null])).toEqual(["model"]);
	});

	test("CAP-3 shared cap: the same edges, with withheld calls in the window that must not count", async () => {
		// No new key: the shared cap is 2 and the withheld bucket its default.
		h = await openCapHarness({ config: { limits: { max_calls_per_day: 2 } } });
		expect(await paths(h, [identified(1)])).toEqual(["model"]);
		h.services.clock.advance(60_000);
		expect(await paths(h, [identified(2), null, null, null])).toEqual([
			"model",
			"model",
			"model",
			"model",
		]);
		h.services.clock.advance(DAY_MS - 60_000 - 1);
		expect(await paths(h, [identified(3)])).toEqual(["capped"]);
		h.services.clock.advance(1);
		// The first identified call left the window; the capped one and the second remain.
		// Exactly 24 hours after the first call, the shared count is the second call plus the
		// capped third: still at the cap of 2.
		expect(await paths(h, [identified(4)])).toEqual(["capped"]);
	});

	test("CAP-3 shared cap: a call exactly 24 hours after both identified calls is on the model path, whatever withheld calls came between", async () => {
		h = await openCapHarness({ config: { limits: { max_calls_per_day: 2 } } });
		expect(await paths(h, [identified(1), identified(2)])).toEqual([
			"model",
			"model",
		]);
		h.services.clock.advance(60_000);
		expect(await paths(h, [null, null, null])).toEqual([
			"model",
			"model",
			"model",
		]);
		h.services.clock.advance(DAY_MS - 60_000);
		expect(await paths(h, [identified(3)])).toEqual(["model"]);
	});

	test("CAP-3 a day is the rolling 24 hours, not the UTC calendar day: calls either side of midnight UTC share a window", async () => {
		h = await openCapHarness({ config: BOTH(2, 50) });
		h.services.clock.set(new Date("2030-01-07T23:59:00.000Z"));
		expect(await paths(h, [null, null])).toEqual(["model", "model"]);
		h.services.clock.set(new Date("2030-01-08T00:01:00.000Z"));
		expect(await paths(h, [null])).toEqual(["capped"]);
	});
});

describe("CAP-6 counting is safe at run time", () => {
	const COUNT_ON_CALLS = /count\(/i;

	function failCapCounts(harness: CapHarness, error: () => Error): void {
		harness.db.beforeStatement = (s) => {
			if (COUNT_ON_CALLS.test(s.sql) && /"calls"/.test(s.sql)) throw error();
		};
	}

	test.each([
		["withheld", null],
		["identified", "+14165550142"],
	])(
		"CAP-6 regression pin: a counter read that fails (not an outage) sends a %s caller to the controlled fallback, never the model",
		async (_label, from) => {
			h = await openCapHarness({
				config: { limits: { max_calls_per_day: 5 } },
			});
			failCapCounts(h, () => new TypeError("cap count exploded"));
			const { session, path } = await h.greet(from);
			expect(path).toBe("capped");
			h.db.beforeStatement = null;
			const failed = (await h.audits()).filter(
				(a) => a.action === "spend_cap_check_failed",
			);
			expect(failed).toHaveLength(1);
			expect(
				said(
					await collect(
						session.handleInput({ kind: "speech", text: "Ana Lima" }),
					),
				).length,
			).toBeGreaterThan(0);
			await session.end("caller_hangup");
			expect(
				(await h.tasks()).filter(
					(t) => t.kind === "callback" && t.callId === session.callId,
				),
			).toHaveLength(1);
			expect(h.scripted.requests).toHaveLength(0);
		},
	);

	test("CAP-6 regression pin: an outage while counting enters spool mode and keeps the lead", async () => {
		h = await openCapHarness({ config: { limits: { max_calls_per_day: 5 } } });
		failCapCounts(
			h,
			() => new DependencyUnavailableError("simulated outage while counting"),
		);
		const session = h.call(null);
		const greeting = said(await collect(session.greet()));
		expect(greeting.some((s) => /trouble with our system/.test(s))).toBe(true);
		expect(greeting).not.toContain(LINES.open_question);
		await collect(session.handleInput({ kind: "speech", text: "Ana Lima" }));
		await session.end("caller_hangup");
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.captured.name).toBe("Ana Lima");
		expect(h.scripted.requests).toHaveLength(0);
	});

	test.each([
		["max_withheld_calls_per_day", null, "missing"],
		["max_withheld_calls_per_day", null, "NaN"],
		["max_calls_per_day", "+14165550142", "missing"],
		["max_calls_per_day", "+14165550142", "NaN"],
		["max_calls_per_number_per_day", "+14165550142", "missing"],
		["max_calls_per_number_per_day", "+14165550142", "NaN"],
	] as const)(
		"CAP-6 defence in depth: a configuration handed in without the schema, with %s %s %s, never gives an unbounded model path",
		async (key, from, how) => {
			h = await openCapHarness({
				services_config: (parsed: BusinessConfig) => {
					const limits = { ...parsed.limits } as Record<string, unknown>;
					if (how === "missing") delete limits[key];
					else limits[key] = Number.NaN;
					return { ...parsed, limits } as unknown as BusinessConfig;
				},
			});
			const { session, path } = await h.greet(from);
			expect(path).toBe("capped");
			await session.end("caller_hangup");
			expect(h.scripted.requests).toHaveLength(0);
		},
	);

	test("CAP-6 a failure writing anything to the task table while a capped call is greeted (the owner alert) never silences the caller or loses the lead", async () => {
		h = await openCapHarness({ config: BOTH(1, 50) });
		expect(await paths(h, [null])).toEqual(["model"]);
		h.db.beforeStatement = (s) => {
			if (/^insert into "tasks"/i.test(s.sql.trim()))
				throw new TypeError("task write exploded");
		};
		const session = h.call(null);
		const greeting = said(await collect(session.greet()));
		h.db.beforeStatement = null;
		expect(greeting.length).toBeGreaterThan(0);
		expect(greeting).not.toContain(LINES.open_question);
		await collect(session.handleInput({ kind: "speech", text: "Ana Lima" }));
		await session.end("caller_hangup");
		const kept =
			(await h.tasks()).some(
				(t) => t.kind === "callback" && t.callId === session.callId,
			) || h.spool.records.some((r) => r.captured.name === "Ana Lima");
		expect(kept).toBe(true);
		expect(h.scripted.requests).toHaveLength(0);
	});
});
