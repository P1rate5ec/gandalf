import { describe, expect, it } from "vitest";
import { idempotencyKey } from "../../../../src/domain/automations/engine/idempotency.js";
import {
	CONTACT_ID,
	expectedKey,
	OTHER_CONTACT_ID,
	OTHER_SUBJECT_ID,
	owned,
	SUBJECT_ID,
} from "./fixtures.js";

/*
 * idempotency.ts (spec E-07):
 *   idempotencyKey({ trigger_id, contact_id, subject_id, occurrence }: unknown): string | null
 *   = "fu1:" + stablePayloadHash({ trigger_id, contact_id, subject_id, occurrence })
 *     (src/domain/confirmation/hash.ts), so it is stable across runs, processes and key
 *     orders, and parts cannot run into each other. The function is not part of it: two
 *     functions sharing a trigger share the key. null unless all four are own, non-empty
 *     strings of a plain object.
 */

const BASE = {
	trigger_id: "review_after_completion",
	contact_id: CONTACT_ID,
	subject_id: SUBJECT_ID,
	occurrence: "first",
};

describe("idempotency: one key per trigger, recipient and trigger instance (E-07)", () => {
	it("E-07: is the specified hash of exactly the four parts, stable across runs", () => {
		expect(idempotencyKey(BASE)).toBe(expectedKey(BASE));
		expect(idempotencyKey(BASE)).toMatch(/^fu1:[0-9a-f]{16}$/);
		expect(idempotencyKey({ ...BASE })).toBe(idempotencyKey(BASE));
	});

	it("E-07: does not depend on the order of the parts", () => {
		const reordered = {
			occurrence: BASE.occurrence,
			subject_id: BASE.subject_id,
			contact_id: BASE.contact_id,
			trigger_id: BASE.trigger_id,
		};
		expect(idempotencyKey(reordered)).toBe(idempotencyKey(BASE));
	});

	it("E-07: differs for a different occurrence, subject, contact or trigger", () => {
		const keys = new Set([
			idempotencyKey(BASE),
			idempotencyKey({ ...BASE, occurrence: "day_2" }),
			idempotencyKey({ ...BASE, occurrence: "day_5" }),
			idempotencyKey({ ...BASE, subject_id: OTHER_SUBJECT_ID }),
			idempotencyKey({ ...BASE, contact_id: OTHER_CONTACT_ID }),
			idempotencyKey({ ...BASE, trigger_id: "referral_after_job" }),
		]);
		expect(keys.size).toBe(6);
	});

	it("E-07: parts cannot run into each other", () => {
		const a = idempotencyKey({ ...BASE, subject_id: "a:b", occurrence: "c" });
		const b = idempotencyKey({ ...BASE, subject_id: "a", occurrence: "b:c" });
		expect(a).not.toBeNull();
		expect(a).not.toBe(b);
		const c = idempotencyKey({
			...BASE,
			subject_id: 'x","occurrence":"y',
			occurrence: "z",
		});
		expect(c).not.toBe(
			idempotencyKey({ ...BASE, subject_id: "x", occurrence: "y" }),
		);
	});

	it("E-07: is shared by functions that share a trigger (3, 9, 20 and 28 send one review request per job)", () => {
		expect(
			owned("review_after_completion").owners.map((f) => f.number),
		).toEqual([3, 9, 20, 28]);
		expect(Object.keys(BASE).sort()).toEqual([
			"contact_id",
			"occurrence",
			"subject_id",
			"trigger_id",
		]);
		expect(idempotencyKey({ ...BASE, function_number: 28 } as never)).toBe(
			idempotencyKey(BASE),
		);
		expect(
			idempotencyKey({
				...BASE,
				switch_key: "automations.f09_google_review.enabled",
			} as never),
		).toBe(idempotencyKey(BASE));
	});

	it("E-07: refuses parts that are missing, empty, not strings or inherited, and never throws", () => {
		for (const name of Object.keys(BASE)) {
			for (const bad of [undefined, null, "", 5, {}, ["x"]])
				expect(
					idempotencyKey({ ...BASE, [name]: bad }),
					`${name}=${String(bad)}`,
				).toBeNull();
		}
		expect(idempotencyKey(Object.create(BASE))).toBeNull();
		for (const input of [null, undefined, "x", 3, [BASE]])
			expect(idempotencyKey(input)).toBeNull();
		const throwing = { ...BASE };
		Object.defineProperty(throwing, "occurrence", {
			enumerable: true,
			get() {
				throw new Error("unreadable");
			},
		});
		expect(() => idempotencyKey(throwing)).not.toThrow();
		expect(idempotencyKey(throwing)).toBeNull();
	});
});
