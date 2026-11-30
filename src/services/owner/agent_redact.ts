import { redactSecrets } from "../../domain/owner_agent/redact_secrets.js";
import { redactDeepCounting } from "../tool_invocations.js";

/** Card numbers (R-15) and token shapes out of every string in a value (invariant 6). */
export function scrub<T>(value: T): T {
	// NUL goes first: dropped after the check, it would join what the check saw apart.
	return secretsOut(redactDeepCounting(nulOut(value, 0)).value, 0) as T;
}

function nulOut(value: unknown, depth: number): unknown {
	if (depth > 32) return null;
	if (typeof value === "string") return value.replaceAll("\u0000", "");
	if (Array.isArray(value)) return value.map((item) => nulOut(item, depth + 1));
	if (value !== null && typeof value === "object")
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [
				key,
				nulOut(item, depth + 1),
			]),
		);
	return value;
}

export function scrubText(text: string): string {
	return scrub(text);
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
