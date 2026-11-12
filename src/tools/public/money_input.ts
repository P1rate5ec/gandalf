import { err, ok, type Result } from "../../domain/shared/result.js";

const MAJOR_UNITS = /^\$?\s*(\d{1,12})(?:\.(\d{1,2}))?$/;

/**
 * A price in major units ("85", "85.5", 85.50) to integer cents by string
 * parsing; no float arithmetic. More than two decimals, negatives, exponents and
 * anything non-numeric are rejected.
 */
export function parseMajorUnitsToCents(
	value: string | number,
): Result<number, { code: "invalid_amount" }> {
	if (typeof value === "number" && !Number.isFinite(value))
		return err({ code: "invalid_amount" });
	const text = (typeof value === "number" ? String(value) : value)
		.trim()
		.replace(/,(?=\d{3}\b)/g, "");
	const match = MAJOR_UNITS.exec(text);
	if (match === null || match[1] === undefined)
		return err({ code: "invalid_amount" });
	const fraction = (match[2] ?? "").padEnd(2, "0");
	const cents = BigInt(match[1]) * 100n + BigInt(fraction);
	if (cents <= 0n || cents > BigInt(Number.MAX_SAFE_INTEGER))
		return err({ code: "invalid_amount" });
	return ok(Number(cents));
}
