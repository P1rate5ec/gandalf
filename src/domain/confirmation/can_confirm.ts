import { err, ok, type Result } from "../shared/result.js";
import type { PendingAction } from "./types.js";

export type ConfirmErrorCode =
	| "no_caller_turn_since_read_back"
	| "expired"
	| "already_resolved"
	| "payload_changed"
	| "read_back_not_spoken"
	| "dtmf_declined"
	| "dtmf_invalid";

export type ConfirmError = { code: ConfirmErrorCode; message: string };

/**
 * Who confirmed: the reply check (code deciding the caller's spoken reply to the awaited,
 * heard read-back) or the keypad. The model is never a source (task 10).
 */
export type ConfirmSource = "reply_check" | "dtmf";

export type ConfirmContext = {
	latest_caller_seq: number;
	now: Date;
	current_payload_hash: string;
	confirmation_source: ConfirmSource;
	dtmf_digits?: string;
};

function fail(code: ConfirmErrorCode, message: string) {
	return err<ConfirmError>({ code, message });
}

/**
 * Commit authority for a pending action. Check order is fixed: status, expiry,
 * payload, read-back spoken, caller-turn ordering, then the confirmation channel. A hostile or
 * malformed input can only ever produce an error, never a confirmation.
 */
export function canConfirm(
	action: PendingAction,
	ctx: ConfirmContext,
): Result<{ confirmed_by: "voice" | "dtmf" }, ConfirmError> {
	if (action.status !== "proposed") {
		return fail(
			"already_resolved",
			`Pending action is ${action.status}, not proposed.`,
		);
	}
	// Negated "<" so that an invalid date (NaN) counts as expired.
	if (!(ctx.now.getTime() < action.expires_at.getTime())) {
		return fail("expired", "The read-back has expired.");
	}
	if (ctx.current_payload_hash !== action.payload_hash) {
		return fail("payload_changed", "The details changed after the read-back.");
	}
	// Strict: only an explicit true counts (a missing or malformed flag refuses).
	if (action.read_back_spoken !== true) {
		return fail(
			"read_back_not_spoken",
			"The read-back has not been reported as spoken to the caller.",
		);
	}
	if (!(ctx.latest_caller_seq > action.issued_after_caller_seq)) {
		return fail(
			"no_caller_turn_since_read_back",
			"The caller has not spoken since the read-back was issued.",
		);
	}
	if (ctx.confirmation_source === "reply_check")
		return ok({ confirmed_by: "voice" });
	if (ctx.confirmation_source !== "dtmf")
		return fail("dtmf_invalid", "Unknown confirmation source.");
	if (ctx.dtmf_digits === "1") return ok({ confirmed_by: "dtmf" });
	if (ctx.dtmf_digits === "2") {
		return fail("dtmf_declined", "The caller pressed 2 to change the details.");
	}
	return fail("dtmf_invalid", "The keypad input was not 1 or 2.");
}
