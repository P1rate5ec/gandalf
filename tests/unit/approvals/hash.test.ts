import { describe, expect, it } from "vitest";
import {
	type ApprovalHashInput,
	approvalHash,
} from "../../../src/domain/approvals/hash.js";
import { stablePayloadHash } from "../../../src/domain/confirmation/hash.js";

/**
 * The approval hash (owner tool server specification, section 4):
 * stablePayloadHash({ kind, action, payload, expires_at, requested_by_id }), the same
 * function that freezes a caller's read-back. Exactly those five parts: nothing else on
 * the row (its id, state or decision columns) may move it.
 */

const BASE: ApprovalHashInput = {
	kind: "owner_action",
	action: "set_lead_status",
	payload: {
		lead_id: "3f2a9c1e-5b7d-4c8e-9a1b-2c3d4e5f6a7b",
		expected_from: "lost",
		to: "new",
	},
	expires_at: new Date("2026-11-19T14:00:00.000Z"),
	requested_by_id: "mcp:test-client",
};

/** Deterministic pseudo-random source (mulberry32). */
function seeded(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
}

const KEY_CHARS = "abcdefghijklmnopqrstuvwxyz_";
function randomKey(random: () => number): string {
	let key = "";
	const length = 1 + Math.floor(random() * 10);
	for (let i = 0; i < length; i++) {
		key += KEY_CHARS[Math.floor(random() * KEY_CHARS.length)];
	}
	return key;
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function randomJson(random: () => number, depth: number): Json {
	const roll = random();
	if (depth > 3 || roll < 0.45) {
		const leaf = random();
		if (leaf < 0.2) return null;
		if (leaf < 0.4) return random() < 0.5;
		if (leaf < 0.7) return Math.floor(random() * 2_000_000) - 1_000_000;
		return randomKey(random);
	}
	if (roll < 0.6) {
		const items: Json[] = [];
		const length = Math.floor(random() * 4);
		for (let i = 0; i < length; i++) items.push(randomJson(random, depth + 1));
		return items;
	}
	const record: { [key: string]: Json } = {};
	const size = 1 + Math.floor(random() * 5);
	for (let i = 0; i < size; i++) {
		record[randomKey(random)] = randomJson(random, depth + 1);
	}
	return record;
}

/** The same value with every object's keys inserted in a shuffled order. */
function reorderKeys(value: Json, random: () => number): Json {
	if (Array.isArray(value))
		return value.map((item) => reorderKeys(item, random));
	if (value === null || typeof value !== "object") return value;
	const keys = Object.keys(value);
	for (let i = keys.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		const a = keys[i];
		const b = keys[j];
		if (a === undefined || b === undefined) continue;
		keys[i] = b;
		keys[j] = a;
	}
	const out: { [key: string]: Json } = {};
	for (const key of keys) {
		const child = value[key];
		if (child !== undefined) out[key] = reorderKeys(child, random);
	}
	return out;
}

/** A copy with one leaf changed, so the value is certainly different. */
function changeOneLeaf(value: Json, random: () => number): Json {
	if (Array.isArray(value)) {
		if (value.length === 0) return ["changed"];
		const index = Math.floor(random() * value.length);
		return value.map((item, i) =>
			i === index ? changeOneLeaf(item, random) : item,
		);
	}
	if (value !== null && typeof value === "object") {
		const keys = Object.keys(value);
		const key = keys[Math.floor(random() * keys.length)];
		if (key === undefined) return { changed: true };
		const child = value[key];
		return { ...value, [key]: changeOneLeaf(child ?? null, random) };
	}
	if (typeof value === "string") return `${value}x`;
	if (typeof value === "number") return value + 1;
	if (typeof value === "boolean") return !value;
	return "was null";
}

describe("approvalHash: what it is", () => {
	it("is stablePayloadHash over exactly the five parts", () => {
		expect(approvalHash(BASE)).toBe(
			stablePayloadHash({
				kind: BASE.kind,
				action: BASE.action,
				payload: BASE.payload,
				expires_at: BASE.expires_at,
				requested_by_id: BASE.requested_by_id,
			}),
		);
	});

	it("is the same value in every run and every version (pinned)", () => {
		expect(approvalHash(BASE)).toBe("b4d123f8c54c1df7");
	});

	it("is 16 lowercase hexadecimal characters", () => {
		expect(approvalHash(BASE)).toMatch(/^[0-9a-f]{16}$/);
	});

	it("ignores anything else on the row (id, state, decision columns)", () => {
		const row = {
			...BASE,
			id: "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a",
			state: "open",
			decided_by: "login:someone",
			result: "approved",
		} as ApprovalHashInput;
		expect(approvalHash(row)).toBe(approvalHash(BASE));
	});
});

describe("approvalHash: each of the five parts moves it", () => {
	const base = approvalHash(BASE);

	it("changes with the kind", () => {
		expect(approvalHash({ ...BASE, kind: "tier4_send" })).not.toBe(base);
	});

	it("changes with the action", () => {
		expect(approvalHash({ ...BASE, action: "record_quote_sent" })).not.toBe(
			base,
		);
	});

	it("changes with any field of the payload", () => {
		expect(
			approvalHash({
				...BASE,
				payload: { ...(BASE.payload as object), to: "won" },
			}),
		).not.toBe(base);
		expect(
			approvalHash({
				...BASE,
				payload: { ...(BASE.payload as object), expected_from: "quoted" },
			}),
		).not.toBe(base);
		expect(
			approvalHash({
				...BASE,
				payload: {
					...(BASE.payload as object),
					lead_id: "3f2a9c1e-5b7d-4c8e-9a1b-2c3d4e5f6a7c",
				},
			}),
		).not.toBe(base);
	});

	it("changes when a payload key is added", () => {
		expect(
			approvalHash({
				...BASE,
				payload: { ...(BASE.payload as object), lost_reason: "price" },
			}),
		).not.toBe(base);
	});

	it("changes with the expiry, by as little as one millisecond", () => {
		expect(
			approvalHash({
				...BASE,
				expires_at: new Date(BASE.expires_at.getTime() + 1),
			}),
		).not.toBe(base);
	});

	it("changes with the requester", () => {
		expect(
			approvalHash({ ...BASE, requested_by_id: "mcp:other-client" }),
		).not.toBe(base);
		expect(approvalHash({ ...BASE, requested_by_id: "system:test" })).not.toBe(
			base,
		);
	});

	it("throws on an invalid expiry instead of hashing it", () => {
		expect(() =>
			approvalHash({ ...BASE, expires_at: new Date(Number.NaN) }),
		).toThrow();
	});
});

describe("approvalHash: properties over seeded random payloads", () => {
	it("is stable under key reordering at every depth (500 payloads)", () => {
		const random = seeded(4242);
		for (let run = 0; run < 500; run++) {
			const payload = randomJson(random, 0);
			const input: ApprovalHashInput = { ...BASE, payload };
			const reordered: ApprovalHashInput = {
				requested_by_id: BASE.requested_by_id,
				payload: reorderKeys(payload, random),
				expires_at: new Date(BASE.expires_at.getTime()),
				action: BASE.action,
				kind: BASE.kind,
			};
			expect(approvalHash(reordered), `run ${run}`).toBe(approvalHash(input));
		}
	});

	it("gives equal hashes for equal inputs built separately (500 payloads)", () => {
		const a = seeded(99);
		const b = seeded(99);
		for (let run = 0; run < 500; run++) {
			const first = approvalHash({ ...BASE, payload: randomJson(a, 0) });
			const second = approvalHash({ ...BASE, payload: randomJson(b, 0) });
			expect(first, `run ${run}`).toBe(second);
		}
	});

	it("changes when any one leaf of the payload changes (500 payloads)", () => {
		const random = seeded(31337);
		for (let run = 0; run < 500; run++) {
			const payload = randomJson(random, 0);
			const changed = changeOneLeaf(payload, random);
			if (JSON.stringify(changed) === JSON.stringify(payload)) continue;
			expect(
				approvalHash({ ...BASE, payload: changed }),
				`run ${run}: ${JSON.stringify(payload)}`,
			).not.toBe(approvalHash({ ...BASE, payload }));
		}
	});
});
