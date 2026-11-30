import * as safety from "../domain/safety/index.js";
import {
	CARD_REDACTION_MARK,
	redactCardNumbers,
} from "../domain/safety/index.js";

/*
 * R-15 extended (H-2, F-03): a card number split across two consecutive caller turns.
 *
 * Worker A owns src/domain/safety and is adding
 *   detectCrossTurnCard(previous, current): { previous; current; redactions }
 * This adapter calls it when the safety module exports it, and otherwise falls back to
 * an equivalent check built from redactCardNumbers: the two (already redacted) texts are
 * joined by a space; if the joined text yields more redactions than the two texts
 * separately, the trailing digit run of the previous turn and the leading digit run of
 * the current turn are both replaced by the card redaction mark.
 */

export interface CrossTurnResult {
	previous: string;
	current: string;
	redactions: number;
}

type Detector = (previous: string, current: string) => CrossTurnResult;

const DIGIT = String.raw`(?:\d+|zero|oh|one|two|three|four|five|six|seven|eight|nine)`;
const SEP = String.raw`(?:[\s.,/\-]|\b(?:dash|slash|and|then)\b)+`;
const RUN = `${DIGIT}(?:${SEP}${DIGIT})*`;
const TRAILING_RUN = new RegExp(`\\b${RUN}[\\s.,!?]*$`, "i");
const LEADING_RUN = new RegExp(`^[\\s]*${RUN}\\b`, "i");

function fallbackDetect(previous: string, current: string): CrossTurnResult {
	const separately =
		redactCardNumbers(previous).redactions +
		redactCardNumbers(current).redactions;
	const joined = redactCardNumbers(`${previous} ${current}`).redactions;
	if (joined <= separately) return { previous, current, redactions: 0 };
	const tail = TRAILING_RUN.exec(previous);
	const head = LEADING_RUN.exec(current);
	if (tail === null || head === null)
		return { previous, current, redactions: 0 };
	return {
		previous: `${previous.slice(0, tail.index)}${CARD_REDACTION_MARK}`.trim(),
		current:
			`${CARD_REDACTION_MARK}${current.slice(head.index + head[0].length)}`.trim(),
		redactions: joined - separately,
	};
}

function workerADetector(): Detector | undefined {
	const candidate = (safety as Record<string, unknown>).detectCrossTurnCard;
	return typeof candidate === "function" ? (candidate as Detector) : undefined;
}

/**
 * Both turns as the caller gave them (raw, not redacted first): the detector normalises and
 * screens them together itself (RD-2; build 1 ruling 1).
 */
export function detectCrossTurnCard(
	previous: string,
	current: string,
): CrossTurnResult {
	const detector = workerADetector() ?? fallbackDetect;
	return detector(previous, current);
}

export const _fallbackDetectForTests = fallbackDetect;
