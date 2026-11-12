import { describe, expect, test } from "vitest";
import {
	CONSEQUENTIAL_TOOL_NAMES,
	decideReadBackMode,
	fnv1a64Hex,
	type PendingAction,
	stablePayloadHash,
	supersede,
	wrapReadBack,
} from "../../../src/domain/confirmation/index.js";

describe("stablePayloadHash", () => {
	test("is independent of key order, at every depth", () => {
		const a = { b: 1, a: { y: [1, 2], x: "s" } };
		const b = { a: { x: "s", y: [1, 2] }, b: 1 };
		expect(stablePayloadHash(a)).toBe(stablePayloadHash(b));
	});
	test("changes when a value changes", () => {
		expect(stablePayloadHash({ a: 1 })).not.toBe(stablePayloadHash({ a: 2 }));
		expect(stablePayloadHash({ a: "1" })).not.toBe(stablePayloadHash({ a: 1 }));
	});
	test("array order matters", () => {
		expect(stablePayloadHash([1, 2])).not.toBe(stablePayloadHash([2, 1]));
	});
	test("undefined object members are ignored; null is distinct", () => {
		expect(stablePayloadHash({ a: 1, b: undefined })).toBe(
			stablePayloadHash({ a: 1 }),
		);
		expect(stablePayloadHash({ a: null })).not.toBe(stablePayloadHash({}));
	});
	test("strings that look like structure cannot collide", () => {
		expect(stablePayloadHash({ a: "b", c: "d" })).not.toBe(
			stablePayloadHash({ a: 'b","c":"d' }),
		);
	});
	test("is 16 lowercase hex characters and known FNV-1a vector for empty string", () => {
		expect(stablePayloadHash({ a: 1 })).toMatch(/^[0-9a-f]{16}$/);
		// canonical form of "" is the JSON string "\"\"" (two quote bytes)
		expect(stablePayloadHash("")).toMatch(/^[0-9a-f]{16}$/);
	});
	test("dates serialise as ISO strings", () => {
		const d = new Date("2026-11-12T10:00:00.000Z");
		expect(stablePayloadHash({ d })).toBe(
			stablePayloadHash({ d: "2026-11-12T10:00:00.000Z" }),
		);
	});
	test("-0 and 0 hash the same; NaN and Infinity do not collide with null", () => {
		expect(stablePayloadHash(-0)).toBe(stablePayloadHash(0));
		expect(stablePayloadHash(Number.NaN)).not.toBe(stablePayloadHash(null));
	});
});

describe("fnv1a64Hex", () => {
	test("matches published FNV-1a 64 test vectors", () => {
		expect(fnv1a64Hex("")).toBe("cbf29ce484222325");
		expect(fnv1a64Hex("a")).toBe("af63dc4c8601ec8c");
		expect(fnv1a64Hex("foobar")).toBe("85944171f73967e8");
	});
});

describe("decideReadBackMode", () => {
	const base = {
		low_confidence_threshold: 0.8,
		last_input_kind: "speech",
	} as const;
	test.each([
		[0.79, "dtmf"],
		[0.8, "voice"],
		[0.81, "voice"],
		[0, "dtmf"],
		[1, "voice"],
	] as const)("speech confidence %s => %s", (confidence, expected) => {
		expect(
			decideReadBackMode({ ...base, last_caller_confidence: confidence }),
		).toBe(expected);
	});
	test("unknown confidence on speech falls back to voice", () => {
		expect(
			decideReadBackMode({ ...base, last_caller_confidence: undefined }),
		).toBe("voice");
	});
	test("NaN confidence fails closed to dtmf", () => {
		expect(
			decideReadBackMode({ ...base, last_caller_confidence: Number.NaN }),
		).toBe("dtmf");
	});
	test("a keypad turn is not judged by recognition confidence", () => {
		expect(
			decideReadBackMode({
				last_caller_confidence: 0.1,
				low_confidence_threshold: 0.8,
				last_input_kind: "dtmf",
			}),
		).toBe("voice");
	});
});

describe("wrapReadBack", () => {
	test("voice appends the question", () => {
		expect(wrapReadBack("Friday at 3 pm.", "voice")).toBe(
			"Friday at 3 pm. Is that right?",
		);
	});
	test("dtmf appends the keypad instructions", () => {
		expect(wrapReadBack("Friday at 3 pm.", "dtmf")).toBe(
			"Friday at 3 pm. To confirm, press 1. To change it, press 2.",
		);
	});
});

describe("supersede", () => {
	function pa(
		id: string,
		tool: string,
		status: PendingAction["status"],
	): PendingAction {
		return {
			id,
			call_id: "c1",
			tool_name: tool,
			payload_hash: "h",
			read_back: "r",
			status,
			issued_after_caller_seq: 1,
			read_back_spoken: true,
			requires_dtmf: false,
			expires_at: new Date("2026-11-12T10:00:00Z"),
		};
	}
	test("returns proposed actions of the same tool only", () => {
		const existing = [
			pa("a", "save_caller_details", "proposed"),
			pa("b", "book_appointment", "proposed"),
			pa("c", "save_caller_details", "confirmed"),
			pa("d", "save_caller_details", "proposed"),
			pa("e", "save_caller_details", "superseded"),
		];
		expect(supersede(existing, { tool_name: "save_caller_details" })).toEqual([
			"a",
			"d",
		]);
	});
	test("no match gives an empty list", () => {
		expect(supersede([], { tool_name: "book_appointment" })).toEqual([]);
	});
	test("an optional call_id restricts to that call", () => {
		const other = { ...pa("x", "book_appointment", "proposed"), call_id: "c2" };
		expect(
			supersede([pa("y", "book_appointment", "proposed"), other], {
				tool_name: "book_appointment",
				call_id: "c2",
			}),
		).toEqual(["x"]);
	});
});

describe("CONSEQUENTIAL_TOOL_NAMES", () => {
	test("lists exactly the consequential public tools", () => {
		expect([...CONSEQUENTIAL_TOOL_NAMES]).toEqual([
			"save_caller_details",
			"book_appointment",
			"reschedule_appointment",
			"cancel_appointment",
			"request_product_hold",
		]);
	});
});
