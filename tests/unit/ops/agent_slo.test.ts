import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

/**
 * P6c: agent SLOs from LOCAL records. Module under test (new): src/ops/agent_slo.ts. Pure: the
 * records and `now` are arguments; no database, no clock, no network. Written against k1 67a7474
 * (TurnMetrics in src/receptionist/types.ts: first_sentence_ms, llm_calls and the four token
 * counts from C2; CALL_END_REASONS in src/domain/shared/enums.ts) and the coder's scout.
 *
 * Input (what a later reader over calls, call_turns and audit_events hands in):
 *   SloRecords = { calls: CallRecord[]; turns: TurnRecord[] }
 *   CallRecord = {
 *     call_id: string (non-empty);
 *     started_at: string;              ISO 8601 WITH a zone (Z or an offset)
 *     ended_at: string | null;         null: still open, never counted
 *     end_reason: CallEndReason | null;
 *     is_seeded: boolean; is_simulated: boolean;   either: never counted (and nor its turns)
 *     inquiry: boolean;                false: wrong number or spam (not_an_inquiry)
 *     caller_turns: integer >= 0;
 *     fallback: boolean;               an llm_fallback_entered on the call
 *     kept_outcome: boolean;           a lead, appointment, hold, caller request, task, a
 *                                      connected transfer or an answered information question
 *     escalation_worthy: boolean;      emergency_triggered, urgent, or a transfer requested
 *     escalation_handled_by: "transfer" | "callback_task" | "voicemail" | null;
 *   }
 *   TurnRecord = {
 *     call_id: string (a call in `calls`); at: string (ISO with a zone);
 *     kind: "greeting" | "reply"; llm_calls: integer >= 0;
 *     first_sentence_ms: number >= 0 | null;
 *     input_tokens, output_tokens, cache_read_tokens, cache_write_tokens: integers >= 0;
 *   }
 *
 * Exports pinned:
 *   SLO_IDS = ["task_success", "escalation_handled", "first_sentence", "cost_per_call"]
 *   SLO_DEFINITIONS: one per id, in that order: { id, target: number | null, window_days,
 *     description, not_measured: string[] } (plus anything else)
 *   SAMPLE_FLOOR = 20
 *   compute(records, { days }, now): SloResult[] in SLO_IDS order,
 *     SloResult = { id, good, total, ratio: number | null, status } with status
 *     "met" | "breached" | "not_measured" | "not_set"
 *   burnAlerts(records, now): BurnAlert[] = { id, window: "24h" | "7d", burn, bad, total }
 *
 * Naming: the latency SLO is "first_sentence", never "first audio": the product records only the
 * brain's first_sentence_ms (caller input to the first say); audio played is not recorded
 * (invariant 9; the scout, section 3). Cost is a token count, a lower bound, with no target until
 * Bobby sets one. All data fictional.
 */

const load = () => import("../../../src/ops/agent_slo.js");

const NOW = new Date("2030-02-01T12:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (msBeforeNow: number) =>
	new Date(NOW.getTime() - msBeforeNow).toISOString();

let n = 0;
type Call = Record<string, unknown> & { call_id: string };
/** A good, counted, ended inquiry call; `ago` is how long before NOW it ended. */
function call(over: Record<string, unknown> = {}, ago = 2 * DAY): Call {
	n++;
	return {
		call_id: `call-${n}`,
		started_at: iso(ago + 5 * 60_000),
		ended_at: iso(ago),
		end_reason: "caller_hangup",
		is_seeded: false,
		is_simulated: false,
		inquiry: true,
		caller_turns: 3,
		fallback: false,
		kept_outcome: true,
		escalation_worthy: false,
		escalation_handled_by: null,
		...over,
	};
}
/** A reply turn of a call: fast, one model request. */
function turn(
	of: Call,
	over: Record<string, unknown> = {},
	ago = 2 * DAY,
): Record<string, unknown> {
	return {
		call_id: of.call_id,
		at: iso(ago),
		kind: "reply",
		llm_calls: 1,
		first_sentence_ms: 800,
		input_tokens: 1200,
		output_tokens: 80,
		cache_read_tokens: 1000,
		cache_write_tokens: 0,
		...over,
	};
}
const many = (count: number, make: (i: number) => Call): Call[] =>
	Array.from({ length: count }, (_, i) => make(i));

async function results(
	records: { calls: unknown[]; turns: unknown[] },
	days = 28,
) {
	const { compute } = await load();
	const out = compute(records as never, { days }, NOW);
	return Object.fromEntries(
		out.map((r: { id: string }) => [r.id, r]),
	) as Record<
		string,
		{
			id: string;
			good: number;
			total: number;
			ratio: number | null;
			status: string;
		}
	>;
}

describe("1. definitions", () => {
	test("four SLOs, in a fixed order, with the agreed targets over 28 days", async () => {
		const { SLO_IDS, SLO_DEFINITIONS, SAMPLE_FLOOR } = await load();
		expect(SLO_IDS).toEqual([
			"task_success",
			"escalation_handled",
			"first_sentence",
			"cost_per_call",
		]);
		expect(SAMPLE_FLOOR).toBe(20);
		const byId = Object.fromEntries(
			SLO_DEFINITIONS.map((d: { id: string }) => [d.id, d]),
		);
		expect(SLO_DEFINITIONS.map((d: { id: string }) => d.id)).toEqual(SLO_IDS);
		expect(byId.task_success).toMatchObject({ target: 0.9, window_days: 28 });
		expect(byId.escalation_handled).toMatchObject({
			target: 1,
			window_days: 28,
		});
		expect(byId.first_sentence).toMatchObject({
			target: 0.95,
			window_days: 28,
		});
		expect(byId.cost_per_call).toMatchObject({ target: null });
		for (const d of SLO_DEFINITIONS as { description: string }[])
			expect(d.description.trim().length).toBeGreaterThan(10);
	});

	test("what is not measured is named: escalation correctness (needs labels), audio, the true cost", async () => {
		const { SLO_DEFINITIONS } = await load();
		const notMeasured = (id: string) =>
			(
				SLO_DEFINITIONS.find((d: { id: string }) => d.id === id) as {
					not_measured: string[];
				}
			).not_measured.join(" ");
		expect(notMeasured("escalation_handled")).toMatch(/correct/i);
		expect(notMeasured("escalation_handled")).toMatch(/label/i);
		expect(notMeasured("first_sentence")).toMatch(/audio/i);
		expect(notMeasured("cost_per_call")).toMatch(/lower bound|price|money/i);
	});

	test("the first-sentence SLO says what it measures and never claims audio", async () => {
		const { SLO_DEFINITIONS } = await load();
		const d = SLO_DEFINITIONS.find(
			(x: { id: string }) => x.id === "first_sentence",
		) as { description: string };
		expect(d.description).toMatch(/first_sentence_ms|first sentence/i);
		expect(d.description).toMatch(/1500/);
	});
});

describe("2. compute: counts, ratio, status", () => {
	test("no records: nothing is met; cost is not_set", async () => {
		const r = await results({ calls: [], turns: [] });
		for (const id of ["task_success", "escalation_handled", "first_sentence"])
			expect(r[id]).toMatchObject({
				good: 0,
				total: 0,
				ratio: null,
				status: "not_measured",
			});
		expect(r.cost_per_call?.status).toBe("not_set");
	});

	test("task_success: 19 good calls is below the floor (not_measured, never met); 20 good is met", async () => {
		const below = await results({ calls: many(19, () => call()), turns: [] });
		expect(below.task_success).toMatchObject({
			good: 19,
			total: 19,
			ratio: 1,
			status: "not_measured",
		});
		const at = await results({ calls: many(20, () => call()), turns: [] });
		expect(at.task_success).toMatchObject({
			good: 20,
			total: 20,
			ratio: 1,
			status: "met",
		});
	});

	test("task_success: 18 of 20 good is met (exactly 90%); 17 of 20 is breached", async () => {
		const bad = () => call({ kept_outcome: false });
		const met = await results({
			calls: [...many(18, () => call()), ...many(2, bad)],
			turns: [],
		});
		expect(met.task_success).toMatchObject({
			good: 18,
			total: 20,
			status: "met",
		});
		expect(met.task_success?.ratio).toBeCloseTo(0.9, 10);
		const breached = await results({
			calls: [...many(17, () => call()), ...many(3, bad)],
			turns: [],
		});
		expect(breached.task_success).toMatchObject({
			good: 17,
			total: 20,
			status: "breached",
		});
	});

	test.each([
		["a provider failure", { end_reason: "provider_failure" }],
		["an internal failure", { end_reason: "internal_failure" }],
		["a limit reached", { end_reason: "limit_reached" }],
		["the model's fallback", { fallback: true }],
		["no usable outcome", { kept_outcome: false }],
	])(
		"task_success: a call ending in %s is bad, even if it kept a lead",
		async (_l, over) => {
			const r = await results({
				calls: [...many(19, () => call()), call(over)],
				turns: [],
			});
			expect(r.task_success).toMatchObject({ good: 19, total: 20 });
		},
	);

	test.each([
		["seeded", { is_seeded: true }],
		["simulated", { is_simulated: true }],
		["still open", { ended_at: null, end_reason: null }],
		["not an inquiry", { inquiry: false }],
		["with no caller turn", { caller_turns: 0 }],
	])("task_success: a call %s is not counted at all", async (_l, over) => {
		const r = await results({
			calls: [
				...many(20, () => call()),
				call({ ...over, kept_outcome: false }),
			],
			turns: [],
		});
		expect(r.task_success).toMatchObject({
			good: 20,
			total: 20,
			status: "met",
		});
	});

	test("escalation_handled: every escalation-worthy call ended in a transfer, a callback task or a voicemail", async () => {
		const ways = ["transfer", "callback_task", "voicemail"];
		const r = await results({
			calls: [
				...many(21, (i) =>
					call({
						escalation_worthy: true,
						escalation_handled_by: ways[i % 3],
					}),
				),
				...many(5, () => call()),
			],
			turns: [],
		});
		expect(r.escalation_handled).toMatchObject({
			good: 21,
			total: 21,
			ratio: 1,
			status: "met",
		});
	});

	test("escalation_handled: one miss is breached at once, below the floor too (safety has no budget)", async () => {
		const r = await results({
			calls: [
				call({ escalation_worthy: true, escalation_handled_by: "transfer" }),
				call({ escalation_worthy: true, escalation_handled_by: null }),
			],
			turns: [],
		});
		expect(r.escalation_handled).toMatchObject({
			good: 1,
			total: 2,
			status: "breached",
		});
		const few = await results({
			calls: [
				call({ escalation_worthy: true, escalation_handled_by: "voicemail" }),
			],
			turns: [],
		});
		expect(few.escalation_handled?.status).toBe("not_measured");
	});

	test("first_sentence: reply turns that called the model; under 1500 ms is good; null or 1500 and over is bad", async () => {
		const c = call();
		const turns = [
			...Array.from({ length: 18 }, () => turn(c)),
			turn(c, { first_sentence_ms: 1499 }),
			turn(c, { first_sentence_ms: 1500 }),
			turn(c, { first_sentence_ms: null }),
			// Not counted: the greeting, and a turn with no model request.
			turn(c, { kind: "greeting", first_sentence_ms: 9000 }),
			turn(c, { llm_calls: 0, first_sentence_ms: null }),
		];
		const r = await results({ calls: [c], turns });
		expect(r.first_sentence).toMatchObject({
			good: 19,
			total: 21,
			status: "breached",
		});
		expect(r.first_sentence?.ratio).toBeCloseTo(19 / 21, 10);
	});

	test("first_sentence: 19 of 20 under the bar is met (95%)", async () => {
		const c = call();
		const r = await results({
			calls: [c],
			turns: [
				...Array.from({ length: 19 }, () => turn(c)),
				turn(c, { first_sentence_ms: 4000 }),
			],
		});
		expect(r.first_sentence).toMatchObject({
			good: 19,
			total: 20,
			status: "met",
		});
	});

	test("first_sentence: the turns of a seeded or simulated call are not counted", async () => {
		const real = call();
		const sim = call({ is_simulated: true });
		const seeded = call({ is_seeded: true });
		const r = await results({
			calls: [real, sim, seeded],
			turns: [
				...Array.from({ length: 20 }, () => turn(real)),
				...Array.from({ length: 5 }, () =>
					turn(sim, { first_sentence_ms: 5000 }),
				),
				...Array.from({ length: 5 }, () =>
					turn(seeded, { first_sentence_ms: 5000 }),
				),
			],
		});
		expect(r.first_sentence).toMatchObject({ good: 20, total: 20 });
	});

	test("cost_per_call: counted calls, never met or breached while no target is set", async () => {
		const calls = many(25, () => call());
		const r = await results({
			calls,
			turns: calls.map((c) => turn(c)),
		});
		expect(r.cost_per_call).toMatchObject({
			total: 25,
			ratio: null,
			status: "not_set",
		});
	});
});

describe("3. the window and UTC", () => {
	test("a call counts by when it ended: just inside the window counts; just outside, or after now, does not", async () => {
		const inside = many(20, () => call({}, 28 * DAY - 1));
		const r = await results({
			calls: [
				...inside,
				call({ kept_outcome: false }, 28 * DAY + 1),
				call({ kept_outcome: false }, -1),
			],
			turns: [],
		});
		expect(r.task_success).toMatchObject({ good: 20, total: 20 });
	});

	test("a turn counts by its own time", async () => {
		const c = call();
		const r = await results({
			calls: [c],
			turns: [
				...Array.from({ length: 20 }, () => turn(c, {}, DAY)),
				turn(c, { first_sentence_ms: 9000 }, 29 * DAY),
				turn(c, { first_sentence_ms: 9000 }, -HOUR),
			],
		});
		expect(r.first_sentence).toMatchObject({ good: 20, total: 20 });
	});

	test("a shorter window counts less", async () => {
		const r = await results(
			{
				calls: [
					...many(20, () => call({}, 2 * DAY)),
					...many(20, () => call({}, 10 * DAY)),
				],
				turns: [],
			},
			7,
		);
		expect(r.task_success?.total).toBe(20);
	});

	test("an offset time is read as the instant it names, in UTC", async () => {
		// 2030-01-04T08:00:00-05:00 is 13:00 UTC: 28 days before NOW is 2030-01-04T12:00Z, so it
		// is inside; read as 08:00 UTC it would be outside.
		const offset = call({
			started_at: "2030-01-04T07:55:00-05:00",
			ended_at: "2030-01-04T08:00:00-05:00",
		});
		const r = await results({
			calls: [...many(19, () => call()), offset],
			turns: [],
		});
		expect(r.task_success?.total).toBe(20);
	});
});

describe("4. burn-rate alerts", () => {
	const ids = (alerts: { id: string; window: string }[]) =>
		alerts.map((a) => `${a.id}/${a.window}`).sort();

	test("no records, and good records: no alert", async () => {
		const { burnAlerts } = await load();
		expect(burnAlerts({ calls: [], turns: [] } as never, NOW)).toEqual([]);
		const calls = many(30, () => call({}, 2 * HOUR));
		expect(
			burnAlerts(
				{ calls, turns: calls.map((c) => turn(c, {}, 2 * HOUR)) } as never,
				NOW,
			),
		).toEqual([]);
	});

	test("fast: task_success burn >= 6 over the last 24 h with at least 3 bad calls alerts", async () => {
		const { burnAlerts } = await load();
		// 7 bad of 10: bad share 0.7, budget 0.1, burn 7.
		const calls = [
			...many(3, () => call({}, 2 * HOUR)),
			...many(7, () => call({ kept_outcome: false }, 2 * HOUR)),
		];
		const alerts = burnAlerts({ calls, turns: [] } as never, NOW);
		expect(ids(alerts)).toContain("task_success/24h");
		const fast = alerts.find(
			(a: { id: string; window: string }) =>
				a.id === "task_success" && a.window === "24h",
		);
		expect(fast).toMatchObject({ bad: 7, total: 10 });
		expect(fast?.burn).toBeCloseTo(7, 10);
	});

	test("fast: two bad calls alone are below the floor of three bad events: no 24 h alert", async () => {
		const { burnAlerts } = await load();
		const calls = many(2, () => call({ kept_outcome: false }, 2 * HOUR));
		expect(ids(burnAlerts({ calls, turns: [] } as never, NOW))).not.toContain(
			"task_success/24h",
		);
	});

	test("fast: burn just under 6 does not alert (5 bad of 10 is burn 5)", async () => {
		const { burnAlerts } = await load();
		const calls = [
			...many(5, () => call({}, 2 * HOUR)),
			...many(5, () => call({ kept_outcome: false }, 2 * HOUR)),
		];
		expect(ids(burnAlerts({ calls, turns: [] } as never, NOW))).not.toContain(
			"task_success/24h",
		);
	});

	test("slow: burn >= 2 over 7 days with at least 20 eligible alerts; 19 eligible does not", async () => {
		const { burnAlerts } = await load();
		// 3 days ago, so none is in the last 24 h. 7 bad of 30: share 0.2333, burn 2.33.
		const calls = [
			...many(23, () => call({}, 3 * DAY)),
			...many(7, () => call({ kept_outcome: false }, 3 * DAY)),
		];
		const alerts = burnAlerts({ calls, turns: [] } as never, NOW);
		expect(ids(alerts)).toEqual(["task_success/7d"]);
		expect(alerts[0]?.burn).toBeCloseTo(7 / 30 / 0.1, 10);
		const few = [
			...many(9, () => call({}, 3 * DAY)),
			...many(10, () => call({ kept_outcome: false }, 3 * DAY)),
		];
		expect(burnAlerts({ calls: few, turns: [] } as never, NOW)).toEqual([]);
	});

	test("slow: a bad call 8 days ago is outside the 7 days", async () => {
		const { burnAlerts } = await load();
		const calls = [
			...many(20, () => call({}, 3 * DAY)),
			...many(10, () => call({ kept_outcome: false }, 8 * DAY)),
		];
		expect(burnAlerts({ calls, turns: [] } as never, NOW)).toEqual([]);
	});

	test("first_sentence: 7 slow of 20 reply turns in the last 24 h alerts (burn 7)", async () => {
		const { burnAlerts } = await load();
		const c = call({}, HOUR);
		const turns = [
			...Array.from({ length: 13 }, () => turn(c, {}, HOUR)),
			...Array.from({ length: 7 }, () =>
				turn(c, { first_sentence_ms: 3000 }, HOUR),
			),
		];
		const alerts = burnAlerts({ calls: [c], turns } as never, NOW);
		expect(ids(alerts)).toContain("first_sentence/24h");
	});

	test("escalation_handled: a single miss in the last 24 h alerts at once (no budget, no floor)", async () => {
		const { burnAlerts } = await load();
		const calls = [
			call({ escalation_worthy: true, escalation_handled_by: null }, HOUR),
		];
		const alerts = burnAlerts({ calls, turns: [] } as never, NOW);
		expect(ids(alerts)).toContain("escalation_handled/24h");
	});

	test("cost_per_call never alerts while no target is set", async () => {
		const { burnAlerts } = await load();
		const calls = many(30, () => call({}, HOUR));
		const turns = calls.map((c) =>
			turn(c, { input_tokens: 900_000, output_tokens: 90_000 }, HOUR),
		);
		expect(
			burnAlerts({ calls, turns } as never, NOW).map(
				(a: { id: string }) => a.id,
			),
		).not.toContain("cost_per_call");
	});
});

describe("5. fail closed", () => {
	const good = () => {
		const c = call();
		return { calls: [c], turns: [turn(c)] };
	};
	const withCall = (over: Record<string, unknown>) => {
		const c = call(over);
		return { calls: [c], turns: [] };
	};
	const withTurn = (over: Record<string, unknown>) => {
		const c = call();
		return { calls: [c], turns: [turn(c, over)] };
	};

	test.each([
		["records not an object", null],
		["no calls list", { turns: [] }],
		["no turns list", { calls: [] }],
		["an empty call_id", withCall({ call_id: "" })],
		["an unknown end_reason", withCall({ end_reason: "vanished" })],
		["ended_at with no zone", withCall({ ended_at: "2030-01-30T10:00:00" })],
		["ended_at not a time", withCall({ ended_at: "yesterday" })],
		["started_at missing", withCall({ started_at: undefined })],
		["is_seeded not a boolean", withCall({ is_seeded: "no" })],
		["caller_turns negative", withCall({ caller_turns: -1 })],
		["caller_turns not whole", withCall({ caller_turns: 1.5 })],
		[
			"an unknown escalation_handled_by",
			withCall({ escalation_worthy: true, escalation_handled_by: "shrug" }),
		],
		["a turn of a call not in calls", { calls: [], turns: [turn(call())] }],
		["a turn kind unknown", withTurn({ kind: "aside" })],
		["first_sentence_ms negative", withTurn({ first_sentence_ms: -1 })],
		["first_sentence_ms NaN", withTurn({ first_sentence_ms: Number.NaN })],
		["llm_calls not whole", withTurn({ llm_calls: 0.5 })],
		["a negative token count", withTurn({ input_tokens: -5 })],
		["a token count as text", withTurn({ output_tokens: "80" })],
		["a turn time with no zone", withTurn({ at: "2030-01-30T10:00:00" })],
	])("compute and burnAlerts throw on %s", async (_label, records) => {
		const { compute, burnAlerts } = await load();
		expect(() => compute(records as never, { days: 28 }, NOW)).toThrow();
		expect(() => burnAlerts(records as never, NOW)).toThrow();
	});

	test("a malformed record outside the window still throws (no half-checked input)", async () => {
		const { compute } = await load();
		const old = call({ caller_turns: -1 }, 400 * DAY);
		expect(() =>
			compute({ calls: [old], turns: [] } as never, { days: 28 }, NOW),
		).toThrow();
	});

	test.each([
		["zero days", 0],
		["negative days", -7],
		["fractional days", 1.5],
	])("a window of %s throws", async (_l, days) => {
		const { compute } = await load();
		expect(() => compute(good() as never, { days }, NOW)).toThrow();
	});

	test("an invalid now throws", async () => {
		const { compute, burnAlerts } = await load();
		expect(() =>
			compute(good() as never, { days: 28 }, new Date("nope")),
		).toThrow();
		expect(() => burnAlerts(good() as never, new Date("nope"))).toThrow();
	});

	test("the input is not changed", async () => {
		const { compute, burnAlerts } = await load();
		const records = good();
		const before = JSON.stringify(records);
		compute(records as never, { days: 28 }, NOW);
		burnAlerts(records as never, NOW);
		expect(JSON.stringify(records)).toBe(before);
	});
});

describe("6. pure and local", () => {
	test("the module reads no clock, database, network or file", () => {
		const source = readFileSync(
			new URL("../../../src/ops/agent_slo.ts", import.meta.url),
			"utf8",
		);
		const code = source
			.split("\n")
			.filter((line) => !/^\s*(\*|\/\/)/.test(line))
			.join("\n");
		expect(code).not.toMatch(/\bDate\.now\(|new Date\(\s*\)|performance\.now/);
		expect(code).not.toMatch(
			/from\s+["'](node:(fs|net|http|https|child_process)|drizzle-orm|pg|@electric-sql)/,
		);
		expect(code).not.toMatch(/\bfetch\(|process\.env/);
		expect(code).not.toMatch(/from\s+["'][^"']*\/(db|adapters|services)\//);
	});
});
