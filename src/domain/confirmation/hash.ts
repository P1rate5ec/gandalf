/**
 * Canonical JSON plus FNV-1a 64-bit. Not cryptographic: it detects accidental or
 * model-driven payload drift between a read-back and a confirmation, nothing more.
 * Pure TypeScript on purpose: the domain layer imports no node built-ins.
 */

const FNV_OFFSET_BASIS_64 = 0xcbf29ce484222325n;
const FNV_PRIME_64 = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;
const MAX_DEPTH = 64;

function canonicalNumber(value: number): string {
	if (Number.isNaN(value)) return '"__NaN__"';
	if (value === Number.POSITIVE_INFINITY) return '"__+Infinity__"';
	if (value === Number.NEGATIVE_INFINITY) return '"__-Infinity__"';
	return JSON.stringify(Object.is(value, -0) ? 0 : value);
}

function canonicalize(value: unknown, depth: number): string | undefined {
	if (depth > MAX_DEPTH) {
		throw new RangeError("payload nesting exceeds the canonicalization limit");
	}
	switch (typeof value) {
		case "string":
			return JSON.stringify(value);
		case "number":
			return canonicalNumber(value);
		case "boolean":
			return value ? "true" : "false";
		case "bigint":
			return `"__bigint:${value.toString()}__"`;
		case "undefined":
		case "function":
		case "symbol":
			return undefined;
		default:
			break;
	}
	if (value === null) return "null";
	if (value instanceof Date) {
		return JSON.stringify(
			Number.isNaN(value.getTime()) ? "__invalid_date__" : value.toISOString(),
		);
	}
	if (Array.isArray(value)) {
		const items = value.map((item) => canonicalize(item, depth + 1) ?? "null");
		return `[${items.join(",")}]`;
	}
	const record = value as Record<string, unknown>;
	const parts: string[] = [];
	for (const key of Object.keys(record).sort()) {
		const encoded = canonicalize(record[key], depth + 1);
		if (encoded !== undefined) parts.push(`${JSON.stringify(key)}:${encoded}`);
	}
	return `{${parts.join(",")}}`;
}

export function fnv1a64Hex(text: string): string {
	let hash = FNV_OFFSET_BASIS_64;
	for (const byte of new TextEncoder().encode(text)) {
		hash ^= BigInt(byte);
		hash = (hash * FNV_PRIME_64) & MASK_64;
	}
	return hash.toString(16).padStart(16, "0");
}

/** Stable 16-hex-character hash of a payload; key order and undefined members do not matter. */
export function stablePayloadHash(payload: unknown): string {
	return fnv1a64Hex(canonicalize(payload, 0) ?? "null");
}
