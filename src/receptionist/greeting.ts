import type { BusinessConfig } from "../config/business.js";
import { LINES } from "./lines.js";
import { spokenBusinessName } from "./prompt.js";

/**
 * R-02: the first utterance is built by code. Disclosure first, the business name only
 * when configured, the recording notice only when recording is enabled, then an open
 * question. One string per sentence.
 */
export function buildGreeting(config: BusinessConfig): string[] {
	const name = spokenBusinessName(config);
	const sentences = [
		config.disclosure.ai_disclosure_text,
		name === undefined ? LINES.thanks_unnamed : LINES.thanks_named(name),
	];
	if (config.disclosure.recording_enabled) {
		sentences.push(
			config.disclosure.recording_notice_text ?? LINES.default_recording_notice,
		);
	}
	sentences.push(LINES.open_question);
	return sentences;
}
