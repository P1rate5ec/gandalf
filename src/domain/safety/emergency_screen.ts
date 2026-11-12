import type { EmergencyLexicon } from "./emergency_lexicon.js";
import { normalizeSpokenText } from "./normalize_text.js";

/** Lowercase, drop apostrophes, turn every other non-alphanumeric run into one space. */
export function normalizeForMatching(text: string): string {
	return text
		.toLowerCase()
		.replace(/['’`]/g, "")
		.replace(/[^a-z0-9]+/g, " ")
		.trim();
}

type Span = { start: number; end: number };

/** Whole-word occurrences of a normalized phrase in a normalized, space-padded haystack. */
function findOccurrences(paddedHaystack: string, phrase: string): Span[] {
	const needle = ` ${phrase} `;
	const spans: Span[] = [];
	let from = 0;
	for (;;) {
		const index = paddedHaystack.indexOf(needle, from);
		if (index < 0) return spans;
		spans.push({ start: index + 1, end: index + 1 + phrase.length });
		from = index + 1;
	}
}

/**
 * Deterministic emergency screen. A phrase counts unless every one of its occurrences
 * lies inside an occurrence of an exclusion; a hazard elsewhere in the sentence still
 * matches. Biased to match: a false positive only plays a safe script.
 */
export function screenForEmergency(
	text: string,
	lexicon: EmergencyLexicon,
): { is_emergency: boolean; matched: string[] } {
	const haystack = ` ${normalizeForMatching(normalizeSpokenText(text))} `;
	const exclusionSpans = lexicon.exclusions.flatMap((exclusion) => {
		const normalized = normalizeForMatching(exclusion);
		return normalized ? findOccurrences(haystack, normalized) : [];
	});
	const matched: string[] = [];
	for (const phrase of lexicon.phrases) {
		const normalized = normalizeForMatching(phrase);
		if (!normalized || matched.includes(phrase)) continue;
		const hasUnexcludedOccurrence = findOccurrences(haystack, normalized).some(
			(span) =>
				!exclusionSpans.some(
					(excluded) =>
						excluded.start <= span.start && span.end <= excluded.end,
				),
		);
		if (hasUnexcludedOccurrence) matched.push(phrase);
	}
	return { is_emergency: matched.length > 0, matched };
}
