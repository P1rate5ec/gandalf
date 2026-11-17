// D-030 round 2 (security review of 2184627, findings CR-1, CR-2, CR-4, CR-7, CR-8; the
// coordinator's rulings): how the call caps count, on the embedded database.
//
// The rule pinned by CAP-7 and CAP-8: a call counts every row of its own bucket that is already
// stored in the window, whatever that row's start time. "In the window" keeps its lower edge
// (a row that started more than 24 hours before this call's start no longer counts, CR-7 as
// ruled); there is no upper edge, so a row whose start time is later than this call's (it read
// the clock later but was stored first, CR-1; or this call's clock stepped back, CR-2) counts.
//
// CAP-10 (CR-4): one rule decides the bucket, for the call and for the stored rows alike: the
// stored caller ID. No stored row escapes every cap.
//
// CAP-11: regression pins for the two accepted limits (CR-7, CR-8), labelled so a change shows.
import { afterEach, describe, expect, test } from "vitest";
import { ManualClock } from "../../../src/adapters/clock/manual.js";
import { SequentialIdGenerator } from "../../../src/adapters/ids/sequential.js";
import { parseBusinessConfig } from "../../../src/config/business.js";
import { calls } from "../../../src/db/schema.js";
import { startCall } from "../../../src/services/calls.js";
import type { ServiceDeps } from "../../../src/services/deps.js";
import { checkSpendCaps } from "../../../src/services/spend_caps.js";
import {
	createHookedTestDatabase,
	type HookedDatabase,
} from "../../support/hooked_db.js";
import { collect, said } from "./support.js";
import {
	type CapHarness,
	DAY_MS,
	identified,
	openCapHarness,
	type Path,
	pathOf,
	START,
} from "./w2_r3_caps_support.js";

let h: CapHarness | undefined;
let raw: HookedDatabase | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
	await raw?.close();
	raw = undefined;
});

const LIMITS = (withheld: number, shared: number, perNumber: number) => ({
	limits: {
		max_withheld_calls_per_day: withheld,
		max_calls_per_day: shared,
		max_calls_per_number_per_day: perNumber,
	},
});

/**
 * One case per bucket: the limits that make only that bucket bite (its limit 1), and the
 * caller IDs of the two calls A and B (both in that bucket).
 */
const BUCKETS = [
	{
		bucket: "withheld",
		cap: "withheld",
		config: LIMITS(1, 50, 50),
		a: null,
		b: null,
	},
	{
		bucket: "per-number",
		cap: "per_number",
		config: LIMITS(50, 50, 1),
		a: identified(11),
		b: identified(11),
	},
	{
		bucket: "shared",
		cap: "per_day",
		config: LIMITS(50, 1, 50),
		a: identified(12),
		b: identified(13),
	},
] as const;

async function paths(
	harness: CapHarness,
	froms: (string | null)[],
): Promise<Path[]> {
	const out: Path[] = [];
	for (const from of froms) out.push(await harness.greetAndHangUp(from));
	return out;
}

describe("CAP-7 (CR-1) a call counts every stored row of its bucket, whatever that row's start time", () => {
	test.each(BUCKETS)(
		"CAP-7 service level, $bucket bucket: A reads the clock before B, but B is stored and checked first; A must count B",
		async ({ cap, config, a, b }) => {
			raw = await createHookedTestDatabase();
			const clock = new ManualClock(START);
			const deps: ServiceDeps = {
				db: raw.db,
				clock,
				ids: new SequentialIdGenerator(),
				config: parseBusinessConfig(config),
			};
			// B started 1 ms after A, and was stored and checked while A's insert was in flight.
			clock.set(new Date(START.getTime() + 1));
			const callB = await startCall(deps, {
				provider: "sim",
				provider_call_id: "b",
				from_e164: b,
				to_e164: null,
				is_simulated: false,
			});
			const verdictB = await checkSpendCaps(deps, {
				call_id: callB.call.id,
				from_e164: callB.call.fromE164,
				started_at: callB.call.startedAt,
			});
			// A read the clock first (START); its row lands only now.
			clock.set(START);
			const callA = await startCall(deps, {
				provider: "sim",
				provider_call_id: "a",
				from_e164: a,
				to_e164: null,
				is_simulated: false,
			});
			const verdictA = await checkSpendCaps(deps, {
				call_id: callA.call.id,
				from_e164: callA.call.fromE164,
				started_at: callA.call.startedAt,
			});
			expect(await raw.db.select().from(calls)).toHaveLength(2);
			// B saw nothing stored: under the limit. A sees B, stored before A's count: over.
			expect({ a: verdictA.over, b: verdictB.over }).toEqual({
				a: cap,
				b: null,
			});
		},
	);

	test.each(BUCKETS)(
		"CAP-7 session level, $bucket bucket: B's whole greeting runs while A's insert is in flight; only one of them reaches the model",
		async ({ config, a, b }) => {
			h = await openCapHarness({ config });
			const harness = h;
			let fired = false;
			let bPath: Path | undefined;
			harness.db.beforeStatement = async (s) => {
				if (fired || !/^insert into "calls"/i.test(s.sql)) return;
				fired = true;
				// A has read the clock; time moves on 1 ms, B starts, is greeted and checked.
				harness.services.clock.advance(1);
				const sessionB = harness.call(b);
				bPath = pathOf(said(await collect(sessionB.greet())));
				await sessionB.end("caller_hangup");
			};
			const sessionA = harness.call(a);
			const aPath = pathOf(said(await collect(sessionA.greet())));
			harness.db.beforeStatement = null;
			await sessionA.end("caller_hangup");
			expect(fired).toBe(true);
			expect({ aPath, bPath }).toEqual({ aPath: "capped", bPath: "model" });
			expect(harness.scripted.requests).toHaveLength(0);
		},
	);
});

describe("CAP-8 (CR-2) a clock that steps backwards does not hide the calls already made", () => {
	test.each(BUCKETS)(
		"CAP-8 $bucket bucket, limit 2: two calls, the clock steps back one hour, the next calls are capped",
		async ({ bucket, a, b }) => {
			const config =
				bucket === "withheld"
					? LIMITS(2, 50, 50)
					: bucket === "per-number"
						? LIMITS(50, 50, 2)
						: LIMITS(50, 2, 50);
			h = await openCapHarness({ config });
			const second = bucket === "shared" ? identified(14) : b;
			const third = bucket === "shared" ? identified(15) : a;
			expect(await paths(h, [a, second])).toEqual(["model", "model"]);
			h.services.clock.advance(-3_600_000);
			expect(await paths(h, [third, b])).toEqual(["capped", "capped"]);
		},
	);

	test("CAP-8 a step back of more than a day still counts the calls already made", async () => {
		h = await openCapHarness({ config: LIMITS(1, 50, 50) });
		expect(await paths(h, [null])).toEqual(["model"]);
		h.services.clock.advance(-(DAY_MS + 3_600_000));
		expect(await paths(h, [null])).toEqual(["capped"]);
	});
});

describe("CAP-10 (CR-4) one rule decides the bucket: no stored row escapes every cap", () => {
	test.each([
		["the Twilio withheld sentinel", "+266696687"],
		["a national number without +", "4165550142"],
	])(
		"CAP-10 five stored rows whose caller ID is %s (not null, does not normalise), all limits 1: only the first is under a cap",
		async (_label, stored) => {
			raw = await createHookedTestDatabase();
			const deps: ServiceDeps = {
				db: raw.db,
				clock: new ManualClock(START),
				ids: new SequentialIdGenerator(),
				config: parseBusinessConfig(LIMITS(1, 1, 1)),
			};
			const verdicts: unknown[] = [];
			for (let i = 0; i < 5; i++) {
				// Rows as an older version, a replay or a hand fix could have stored them; startCall
				// itself never stores such a value today.
				const id = `00000000-0000-4000-8000-0000000001${10 + i}`;
				await raw.db.insert(calls).values({
					id,
					direction: "inbound",
					provider: "sim",
					providerCallId: `legacy-${i}`,
					fromE164: stored,
					toE164: null,
					startedAt: START,
					isSimulated: false,
					createdAt: START,
				});
				const verdict = await checkSpendCaps(deps, {
					call_id: id,
					from_e164: stored,
					started_at: START,
				});
				verdicts.push(verdict.over);
			}
			expect(verdicts[0]).toBeNull();
			expect(verdicts.slice(1).every((v) => v !== null)).toBe(true);
		},
	);
});

describe("CAP-11 regression pins for the accepted limits (labelled: a change here must update the review's register)", () => {
	test("CAP-11 ACCEPTED LIMIT CR-8, regression pin: a burst of same-instant calls may be capped below the limit, but every call is answered and every capped caller's lead is kept", async () => {
		h = await openCapHarness({ config: LIMITS(3, 50, 50) });
		const harness = h;
		const sessions = Array.from({ length: 10 }, () => harness.call(null));
		const got = await Promise.all(
			sessions.map(async (s) => pathOf(said(await collect(s.greet())))),
		);
		expect(got.filter((p) => p === "other")).toEqual([]);
		expect(got.filter((p) => p === "model").length).toBeLessThanOrEqual(3);
		for (const [i, s] of sessions.entries()) {
			if (got[i] === "capped")
				await collect(s.handleInput({ kind: "speech", text: "Ana Lima" }));
			await s.end("caller_hangup");
		}
		const tasks = await harness.tasks();
		for (const [i, s] of sessions.entries())
			if (got[i] === "capped")
				expect(
					tasks.filter((t) => t.kind === "callback" && t.callId === s.callId),
					`capped call ${i}`,
				).toHaveLength(1);
		expect(harness.scripted.requests).toHaveLength(0);
	});

	test("CAP-11 ACCEPTED LIMIT CR-7, regression pin: the window's lower edge is open, so with limit 1 a call at T and one at exactly T + 24 h both reach the model", async () => {
		h = await openCapHarness({ config: LIMITS(1, 50, 50) });
		expect(await paths(h, [null])).toEqual(["model"]);
		h.services.clock.advance(DAY_MS);
		expect(await paths(h, [null])).toEqual(["model"]);
	});

	test("CAP-11 regression pin for CR-7: 1 ms before T + 24 h the call at T still counts", async () => {
		h = await openCapHarness({ config: LIMITS(1, 50, 50) });
		expect(await paths(h, [null])).toEqual(["model"]);
		h.services.clock.advance(DAY_MS - 1);
		expect(await paths(h, [null])).toEqual(["capped"]);
	});
});
