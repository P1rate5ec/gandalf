/** A money amount or percentage the assistant is about to speak. null = not an exact integer value. */
export type SpokenClaim =
	| {
			kind: "money";
			raw: string;
			start: number;
			end: number;
			amount_cents: number | null;
	  }
	| {
			kind: "percent";
			raw: string;
			start: number;
			end: number;
			bps: number | null;
	  };

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * digits (with optional fraction) * multiplier * scale / 10^fraction_digits, only when
 * that is an exact safe integer; otherwise null. BigInt keeps huge inputs honest.
 */
export function exactScaledInteger(
	integerPart: string,
	fractionPart: string | undefined,
	multiplier: bigint,
	scale: bigint,
): number | null {
	const fraction = fractionPart ?? "";
	const numerator =
		BigInt(`${integerPart.replaceAll(",", "")}${fraction}`) *
		multiplier *
		scale;
	const denominator = 10n ** BigInt(fraction.length);
	if (numerator % denominator !== 0n) return null;
	const result = numerator / denominator;
	return result <= MAX_SAFE ? Number(result) : null;
}

/** The currency or percent word right after a position, if any. */
export function wordAfter(
	text: string,
	position: number,
	words: string,
): { word: string; end: number } | null {
	const match = new RegExp(String.raw`^[\s-]+(${words})(?![a-z])`, "i").exec(
		text.slice(position),
	);
	const word = match?.[1];
	return match && word ? { word, end: position + match[0].length } : null;
}

export function isPrecededByPoint(text: string, position: number): boolean {
	return /\bpoint\s+$/i.test(text.slice(0, position));
}
