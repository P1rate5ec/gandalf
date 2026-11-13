// R-05 extended (security T-04): nothing confirms before the read-back was reported spoken.
import { describe, expect, test } from "vitest";
import {
	canConfirm,
	type PendingAction,
	stablePayloadHash,
} from "../../../src/domain/confirmation/index.js";

const HASH = stablePayloadHash({ slot: "2026-11-20T15:00Z" });
const action = (overrides: Partial<PendingAction> = {}): PendingAction => ({
	id: "pa_1",
	call_id: "call_1",
	tool_name: "book_appointment",
	payload_hash: HASH,
	read_back: "Friday at 3 pm.",
	status: "proposed",
	issued_after_caller_seq: 4,
	read_back_spoken: false,
	expires_at: new Date("2026-11-12T10:05:00.000Z"),
	...overrides,
});
const ctx = {
	latest_caller_seq: 5,
	now: new Date("2026-11-12T10:01:00.000Z"),
	current_payload_hash: HASH,
};

describe("read_back_not_spoken", () => {
	test.each([
		["voice", { confirmation_source: "reply_check" as const }],
		["keypad 1", { confirmation_source: "dtmf" as const, dtmf_digits: "1" }],
	])("%s is refused while the read-back is unspoken", (_label, channel) => {
		expect(canConfirm(action(), { ...ctx, ...channel })).toMatchObject({
			ok: false,
			error: { code: "read_back_not_spoken" },
		});
	});

	test("a malformed flag (not exactly true) refuses: fail closed", () => {
		const bad = {
			...action(),
			read_back_spoken: "yes",
		} as unknown as PendingAction;
		expect(
			canConfirm(bad, { ...ctx, confirmation_source: "reply_check" }).ok,
		).toBe(false);
	});

	test("status, expiry and payload are still checked first", () => {
		expect(
			canConfirm(action({ status: "confirmed" }), {
				...ctx,
				confirmation_source: "reply_check",
			}),
		).toMatchObject({ error: { code: "already_resolved" } });
		expect(
			canConfirm(action(), {
				...ctx,
				now: new Date("2026-11-12T10:05:00.000Z"),
				confirmation_source: "reply_check",
			}),
		).toMatchObject({ error: { code: "expired" } });
	});

	test("once spoken, the existing ordering rule applies", () => {
		expect(
			canConfirm(action({ read_back_spoken: true }), {
				...ctx,
				confirmation_source: "reply_check",
			}),
		).toMatchObject({ ok: true });
		expect(
			canConfirm(action({ read_back_spoken: true }), {
				...ctx,
				latest_caller_seq: 4,
				confirmation_source: "reply_check",
			}),
		).toMatchObject({ error: { code: "no_caller_turn_since_read_back" } });
	});
});
