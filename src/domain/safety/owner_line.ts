import type { FactLedger } from "./fact_ledger.js";
import { redactCardNumbers } from "./redact_card_numbers.js";
import { guardSpokenClaims } from "./spoken_claims_guard.js";

/*
 * D-165: the checks a line the owner sends into a live call passes before it is queued (the
 * owner's side, with an empty ledger: stricter) and again before it is said (the brain, with the
 * call's own ledger). The same guard every model sentence passes (R-11); no card number
 * (invariant 6); nothing a voice cannot say. Pure.
 */

export const OWNER_LINE_MAX_CHARS = 300;

const INVISIBLE = /[\p{Cc}\p{Cf}\u2028\u2029]/u;

export type OwnerLineProblem =
	| "empty"
	| "too_long"
	| "bad_characters"
	| "holds_card"
	| "unconfirmed_figure";

export function ownerLineProblem(
	text: string,
	ledger: FactLedger,
): OwnerLineProblem | undefined {
	const line = text.trim();
	if (line === "") return "empty";
	if (line.length > OWNER_LINE_MAX_CHARS) return "too_long";
	if (INVISIBLE.test(line)) return "bad_characters";
	if (redactCardNumbers(line).redactions > 0) return "holds_card";
	if (!guardSpokenClaims(line, ledger).ok) return "unconfirmed_figure";
	return undefined;
}
