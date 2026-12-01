import { redactSecrets } from "../../domain/owner_agent/redact_secrets.js";
import { digitNormalForm } from "../../domain/safety/digit_normal_form.js";
import { CARD_REDACTION_MARK } from "../../domain/safety/index.js";
import { redactDeepCounting } from "../tool_invocations.js";

/** Card numbers (R-15) and token shapes out of every string in a value (invariant 6). */
export function scrub<T>(value: T): T {
	// The digit normal form goes first (D-137): an invisible character, a mark or a control
	// left in would keep apart, for the check, digits that are read (or fenced later) as one card.
	return secretsOut(redactDeepCounting(normalOut(value, 0)).value, 0) as T;
}

/**
 * A text in the form the card check reads it in (digitNormalForm). One that cannot be put in it
 * is treated as holding a card: only the card redaction mark is left (fail closed, D-137).
 */
export function digitNormalText(text: string): string {
	const normal = digitNormalForm(text);
	return normal.ok ? normal.text : CARD_REDACTION_MARK;
}

function normalOut(value: unknown, depth: number): unknown {
	if (depth > 32) return null;
	if (typeof value === "string") return digitNormalText(value);
	if (Array.isArray(value))
		return value.map((item) => normalOut(item, depth + 1));
	if (value !== null && typeof value === "object")
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [
				key,
				normalOut(item, depth + 1),
			]),
		);
	return value;
}

export function scrubText(text: string): string {
	return scrub(text);
}

/**
 * scrub's card stage alone, on a text already in the digit normal form: cards (and, when the
 * text held one, labelled security codes) out; `cards` says whether it held one.
 */
export function cardsOutText(text: string): { text: string; cards: boolean } {
	const out = redactDeepCounting(text);
	return { text: String(out.value), cards: out.redactions > 0 };
}

/** scrub's last stage alone: token and key shapes out. */
export function secretsOutText(text: string): string {
	return String(secretsOut(text, 0));
}

function secretsOut(value: unknown, depth: number): unknown {
	if (depth > 32) return null;
	if (typeof value === "string")
		// PostgreSQL text cannot hold NUL (and none is left to join anything: see scrub).
		return redactSecrets(value).text.replaceAll("\u0000", "");
	if (Array.isArray(value))
		return value.map((item) => secretsOut(item, depth + 1));
	if (value !== null && typeof value === "object")
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [
				key,
				secretsOut(item, depth + 1),
			]),
		);
	return value;
}
