import { describe, expect, test } from "vitest";
import {
	canConfirm,
	type PendingAction,
	stablePayloadHash,
} from "../../../src/domain/confirmation/index.js";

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
		requires_dtmf: false,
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
		confirmation_source: "model",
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
	test("dtmf 1 confirms a dtmf-required action", () => {
		const c = ctx({ confirmation_source: "dtmf", dtmf_digits: "1" });
		expect(codeOf(canConfirm(action({ requires_dtmf: true }), c))).toBe(
			"ok:dtmf",
		);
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
	type Row = {
		requires_dtmf: boolean;
		source: "model" | "dtmf";
		digits: string | undefined;
		expected: string;
	};
	const rows: Row[] = [
		{
			requires_dtmf: true,
			source: "model",
			digits: undefined,
			expected: "dtmf_required",
		},
		{
			requires_dtmf: true,
			source: "model",
			digits: "1",
			expected: "dtmf_required",
		},
		{ requires_dtmf: true, source: "dtmf", digits: "1", expected: "ok:dtmf" },
		{
			requires_dtmf: true,
			source: "dtmf",
			digits: "2",
			expected: "dtmf_declined",
		},
		{
			requires_dtmf: true,
			source: "dtmf",
			digits: "3",
			expected: "dtmf_invalid",
		},
		{
			requires_dtmf: true,
			source: "dtmf",
			digits: "11",
			expected: "dtmf_invalid",
		},
		{
			requires_dtmf: true,
			source: "dtmf",
			digits: " 1",
			expected: "dtmf_invalid",
		},
		{
			requires_dtmf: true,
			source: "dtmf",
			digits: "",
			expected: "dtmf_invalid",
		},
		{
			requires_dtmf: true,
			source: "dtmf",
			digits: undefined,
			expected: "dtmf_invalid",
		},
		{
			requires_dtmf: false,
			source: "model",
			digits: undefined,
			expected: "ok:voice",
		},
		{ requires_dtmf: false, source: "dtmf", digits: "1", expected: "ok:dtmf" },
		{
			requires_dtmf: false,
			source: "dtmf",
			digits: "2",
			expected: "dtmf_declined",
		},
		{
			requires_dtmf: false,
			source: "dtmf",
			digits: "#",
			expected: "dtmf_invalid",
		},
		{
			requires_dtmf: false,
			source: "dtmf",
			digits: "12",
			expected: "dtmf_invalid",
		},
	];
	test.each(rows)(
		"requires_dtmf=$requires_dtmf source=$source digits=$digits => $expected",
		({ requires_dtmf, source, digits, expected }) => {
			const base = ctx({ confirmation_source: source });
			const c: Ctx =
				digits === undefined ? base : { ...base, dtmf_digits: digits };
			expect(codeOf(canConfirm(action({ requires_dtmf }), c))).toBe(expected);
		},
	);
	test("errors carry a non-empty message", () => {
		const r = canConfirm(action({ status: "declined" }), ctx());
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error.message.length).toBeGreaterThan(0);
	});
});
