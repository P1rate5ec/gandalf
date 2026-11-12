import type { TurnKind } from "../shared/enums.js";

export type ReadBackMode = "voice" | "dtmf";

/**
 * Low recognition confidence on a spoken turn asks for keypad confirmation.
 * Strictly below the threshold is "low". Unknown confidence is not judged (voice);
 * a NaN confidence is garbage and fails closed to dtmf. Non-speech input is not
 * judged by recognition confidence.
 */
export function decideReadBackMode(input: {
	last_caller_confidence: number | undefined;
	low_confidence_threshold: number;
	last_input_kind: TurnKind;
}): ReadBackMode {
	if (input.last_input_kind !== "speech") return "voice";
	const confidence = input.last_caller_confidence;
	if (confidence === undefined) return "voice";
	if (Number.isNaN(confidence)) return "dtmf";
	return confidence < input.low_confidence_threshold ? "dtmf" : "voice";
}

export function wrapReadBack(readBack: string, mode: ReadBackMode): string {
	return mode === "voice"
		? `${readBack} Is that right?`
		: `${readBack} To confirm, press 1. To change it, press 2.`;
}
