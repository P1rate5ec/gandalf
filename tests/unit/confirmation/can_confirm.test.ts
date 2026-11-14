import { describe, expect, test } from "vitest";
import {
	canConfirm,
	type PendingAction,
	stablePayloadHash,
} from "../../../src/domain/confirmation/index.js";
import { expectErr } from "../../support/narrow.js";

const ISSUED = new Date("2026-11-12T10:00:00.000Z");
const EXPIRES = new Date("2026-11-12T10:05:00.000Z");

function action(overrides: Partial<PendingAction> = {}): PendingAction {
	return {
		id: "pa_1",
		call_id: "call_1",
		tool_name: "book_appointment",
		payload_hash: stablePayloadHash({ slot: "2026-11-20T15:00Z" }),
		read_back: "Friday at 3 pm.",
		status: "proposed",
		issued_after_caller_seq: 4,
		read_back_spoken: true,
		expires_at: EXPIRES,
		...overrides,
	};
}

type Ctx = Parameters<typeof canConfirm>[1];
function ctx(overrides: Partial<Ctx> = {}): Ctx {
	return {
		latest_caller_seq: 5,
		now: new Date(ISSUED.getTime() + 1000),
		current_payload_hash: action().payload_hash,
		confirmation_source: "reply_check",
		...overrides,
	};
}

function codeOf(result: ReturnType<typeof canConfirm>): string {
	return result.ok ? `ok:${result.value.confirmed_by}` : result.error.code;
}

describe("canConfirm happy paths", () => {
	test("model confirmation after a later caller turn confirms by voice", () => {
		expect(codeOf(canConfirm(action(), ctx()))).toBe("ok:voice");
	});
	test("dtmf 1 confirms a non-dtmf action by dtmf", () => {
		const c = ctx({ confirmation_source: "dtmf", dtmf_digits: "1" });
		expect(codeOf(canConfirm(action(), c))).toBe("ok:dtmf");
	});
});

describe("canConfirm ordering", () => {
	test("adversarial: model confirms in the same turn it issued the read-back", () => {
		const c = ctx({ latest_caller_seq: 4 });
		expect(codeOf(canConfirm(action(), c))).toBe(
			"no_caller_turn_since_read_back",
		);
	});
	test("a caller turn older than the read-back does not count", () => {
		const c = ctx({ latest_caller_seq: 3 });
		expect(codeOf(canConfirm(action(), c))).toBe(
			"no_caller_turn_since_read_back",
		);
	});
	test("exactly one caller turn after the read-back is enough", () => {
		expect(codeOf(canConfirm(action(), ctx({ latest_caller_seq: 5 })))).toBe(
			"ok:voice",
		);
	});
	test("dtmf cannot bypass the caller-turn ordering", () => {
		const c = ctx({
			latest_caller_seq: 4,
			confirmation_source: "dtmf",
			dtmf_digits: "1",
		});
		expect(codeOf(canConfirm(action(), c))).toBe(
			"no_caller_turn_since_read_back",
		);
	});
});

describe("canConfirm expiry (boundary at the exact instant)", () => {
	test.each([
		[-1, "ok:voice"],
		[0, "expired"],
		[1, "expired"],
		[60_000, "expired"],
	])("now = expires_at + %i ms", (offsetMs, expected) => {
		const c = ctx({ now: new Date(EXPIRES.getTime() + offsetMs) });
		expect(codeOf(canConfirm(action(), c))).toBe(expected);
	});
	test("an invalid expires_at fails closed as expired", () => {
		const a = action({ expires_at: new Date(Number.NaN) });
		expect(codeOf(canConfirm(a, ctx()))).toBe("expired");
	});
	test("an invalid now fails closed as expired", () => {
		expect(
			codeOf(canConfirm(action(), ctx({ now: new Date(Number.NaN) }))),
		).toBe("expired");
	});
});

describe("canConfirm status and payload", () => {
	test.each([
		"confirmed",
		"superseded",
		"expired",
		"declined",
		"failed",
	] as const)("status %s is already_resolved", (status) => {
		expect(codeOf(canConfirm(action({ status }), ctx()))).toBe(
			"already_resolved",
		);
	});
	test("payload changed after the read-back", () => {
		const c = ctx({
			current_payload_hash: stablePayloadHash({ slot: "2026-11-21T15:00Z" }),
		});
		expect(codeOf(canConfirm(action(), c))).toBe("payload_changed");
	});
	test("already_resolved is reported before expiry and payload checks", () => {
		const c = ctx({
			now: new Date(EXPIRES.getTime() + 5),
			current_payload_hash: "other",
		});
		expect(codeOf(canConfirm(action({ status: "confirmed" }), c))).toBe(
			"already_resolved",
		);
	});
});

describe("canConfirm dtmf truth table", () => {
	// Task 10: no action requires the keypad any more (requires_dtmf is gone), so the 14
	// rows collapse to these 10 distinct (source, digits) pairs; the reply check is the
	// voice source.
	type Row = {
		source: "reply_check" | "dtmf";
		digits: string | undefined;
		expected: string;
	};
	const rows: Row[] = [
		{ source: "dtmf", digits: "3", expected: "dtmf_invalid" },
		{ source: "dtmf", digits: "11", expected: "dtmf_invalid" },
		{ source: "dtmf", digits: " 1", expected: "dtmf_invalid" },
		{ source: "dtmf", digits: "", expected: "dtmf_invalid" },
		{ source: "dtmf", digits: undefined, expected: "dtmf_invalid" },
		{ source: "reply_check", digits: undefined, expected: "ok:voice" },
		{ source: "dtmf", digits: "1", expected: "ok:dtmf" },
		// Task 12, fix round 1 (ruling K): only closeAction declines; "2" is not a confirmation.
		{ source: "dtmf", digits: "2", expected: "dtmf_invalid" },
		{ source: "dtmf", digits: "#", expected: "dtmf_invalid" },
		{ source: "dtmf", digits: "12", expected: "dtmf_invalid" },
	];
	test.each(rows)(
		"source=$source digits=$digits => $expected",
		({ source, digits, expected }) => {
			const base = ctx({ confirmation_source: source });
			const c: Ctx =
				digits === undefined ? base : { ...base, dtmf_digits: digits };
			expect(codeOf(canConfirm(action(), c))).toBe(expected);
		},
	);
	// Ruling K: no keypad digits give dtmf_declined any more; everything but "1" is invalid.
	test.each(["2", "2#", "22", "3", "", "1#"])(
		"source dtmf with digits %j never gives dtmf_declined",
		(digits) => {
			const c: Ctx = {
				...ctx({ confirmation_source: "dtmf" }),
				dtmf_digits: digits,
			};
			expect(codeOf(canConfirm(action(), c))).toBe("dtmf_invalid");
		},
	);
	test("errors carry a non-empty message", () => {
		const r = canConfirm(action({ status: "declined" }), ctx());
		expect(expectErr(r).error.message.length).toBeGreaterThan(0);
	});
});

// Task 10, fix round 1: a source other than reply_check or dtmf (the removed "model") fails
// closed, whatever digits come with it, before the keypad digits are looked at.
describe("canConfirm unknown confirmation source", () => {
	test.each([{ dtmf_digits: undefined }, { dtmf_digits: "1" }])(
		"source model (removed) with digits $dtmf_digits is refused dtmf_invalid",
		({ dtmf_digits }) => {
			const c = ctx({
				confirmation_source: "model" as never,
				...(dtmf_digits !== undefined ? { dtmf_digits } : {}),
			});
			const result = canConfirm(action(), c);
			expect(codeOf(result)).toBe("dtmf_invalid");
			expect(result.ok ? "" : result.error.message).toBe(
				"Unknown confirmation source.",
			);
		},
	);
});
