import { redactSecrets } from "../../domain/owner_agent/redact_secrets.js";
import { redactDeepCounting } from "../tool_invocations.js";

/** Card numbers (R-15) and token shapes out of every string in a value (invariant 6). */
export function scrub<T>(value: T): T {
	return secretsOut(redactDeepCounting(value).value, 0) as T;
}

export function scrubText(text: string): string {
	return scrub(text);
}

function secretsOut(value: unknown, depth: number): unknown {
	if (depth > 32) return null;
	if (typeof value === "string")
		// PostgreSQL text cannot hold NUL.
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
