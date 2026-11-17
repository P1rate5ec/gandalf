// D-030 CAP-1, CAP-2, CAP-5 (SEC-2, SEC-3): two separate daily buckets.
// A call whose caller ID is withheld, missing or unparseable (stored as null by
// src/services/caller_id.ts) counts against `limits.max_withheld_calls_per_day` only, never
// against the shared `limits.max_calls_per_day`; calls with a caller ID never use up the
// withheld bucket. CAP-5 pins the known spoofing limit.
import { afterEach, describe, expect, test } from "vitest";
import { CALLER } from "./support.js";
import {
	type CapHarness,
	capsReached,
	identified,
	openCapHarness,
	type Path,
	WITHHELD_FORMS,
} from "./w2_r3_caps_support.js";

let h: CapHarness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

async function paths(
	harness: CapHarness,
	froms: (string | null)[],
): Promise<Path[]> {
	const out: Path[] = [];
	for (const from of froms) out.push(await harness.greetAndHangUp(from));
	return out;
}

describe("CAP-1 withheld calls use their own bucket, never the shared cap", () => {
	test("CAP-1 any number of withheld calls (default bucket 50) leaves identified callers on the model path until identified calls fill the shared cap", async () => {
		// No new key: the withheld bucket is its default (50); the shared cap is 2.
		h = await openCapHarness({ config: { limits: { max_calls_per_day: 2 } } });
		const withheld = await paths(h, Array(10).fill(null));
		expect(withheld).toEqual(Array(10).fill("model"));
		expect(await paths(h, [identified(1), identified(2)])).toEqual([
			"model",
			"model",
		]);
		// The shared cap is reached by the two calls with caller IDs, not by the ten withheld.
		expect(await paths(h, [identified(3)])).toEqual(["capped"]);
		expect(await capsReached(h)).toEqual(["per_day"]);
		expect(h.scripted.requests).toHaveLength(0);
	});

	test("CAP-1 a full withheld bucket caps withheld callers only; an identified caller is still on the model path", async () => {
		h = await openCapHarness({
			config: {
				limits: { max_withheld_calls_per_day: 2, max_calls_per_day: 50 },
			},
		});
		expect(await paths(h, [null, null, null, null])).toEqual([
			"model",
			"model",
			"capped",
			"capped",
		]);
		expect(await paths(h, [identified(1)])).toEqual(["model"]);
		// The audit names the bucket that tripped; never the shared cap.
		expect(await capsReached(h)).toEqual(["withheld", "withheld"]);
	});

	test("CAP-1 every withheld, missing or unparseable caller-ID form counts in the withheld bucket", async () => {
		h = await openCapHarness({
			config: {
				limits: { max_withheld_calls_per_day: 1, max_calls_per_day: 1 },
			},
		});
		const [first, ...rest] = WITHHELD_FORMS;
		expect(await paths(h, [first ?? null])).toEqual(["model"]);
		expect(await paths(h, rest)).toEqual(rest.map(() => "capped"));
		expect(await capsReached(h)).toEqual(rest.map(() => "withheld"));
		// None of them used the shared cap of 1: the first identified caller still gets the model.
		expect(await paths(h, [identified(1)])).toEqual(["model"]);
	});
});

describe("CAP-2 calls with caller IDs never use up the withheld bucket", () => {
	test("CAP-2 after the shared cap is full, a withheld caller (default bucket) is still on the model path", async () => {
		h = await openCapHarness({ config: { limits: { max_calls_per_day: 2 } } });
		expect(
			await paths(h, [identified(1), identified(2), identified(3)]),
		).toEqual(["model", "model", "capped"]);
		expect(await paths(h, [null])).toEqual(["model"]);
	});

	test("CAP-2 ten identified calls leave the whole withheld bucket of 2 available", async () => {
		h = await openCapHarness({
			config: {
				limits: { max_withheld_calls_per_day: 2, max_calls_per_day: 50 },
			},
		});
		const ids = Array.from({ length: 10 }, (_, i) => identified(i + 1));
		expect(await paths(h, ids)).toEqual(ids.map(() => "model"));
		expect(await paths(h, [null, null, null])).toEqual([
			"model",
			"model",
			"capped",
		]);
		expect(await capsReached(h)).toEqual(["withheld"]);
	});
});

describe("CAP-5 known limit (D-030, SEC-3): spoofing one customer's number caps that customer for the window", () => {
	test("CAP-5 KNOWN LIMIT, regression pin: calls spoofing a customer's number put the real customer on the fallback; other callers are unaffected", async () => {
		// A cap cannot tell a spoofer from the caller without attestation from the transport
		// (arrives with the live phase). If this test starts failing, the limit changed: update
		// D-030, docs/limitations.md (SEC-3) and docs/threat_model.md (T-10) with the change.
		h = await openCapHarness({
			config: { limits: { max_calls_per_number_per_day: 2 } },
		});
		// Two calls "from" the customer's number, placed by someone else.
		expect(await paths(h, [CALLER, CALLER])).toEqual(["model", "model"]);
		// The customer calls: capped for the rest of the 24-hour window.
		expect(await paths(h, [CALLER])).toEqual(["capped"]);
		expect(await capsReached(h)).toEqual(["per_number"]);
		// Another customer and a withheld caller are not touched.
		expect(await paths(h, [identified(7), null])).toEqual(["model", "model"]);
	});
});
