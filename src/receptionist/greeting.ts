import type { BusinessConfig } from "../config/business.js";
import { LINES } from "./lines.js";
import { spokenBusinessName } from "./prompt.js";

/**
 * R-02: the first utterance is built by code. Disclosure first, the business name only
 * when configured, the recording notice only when recording is enabled, then an open
 * question unless `openQuestion` is false (a capped call, O-6). One string per sentence.
 */
export function buildGreeting(
	config: BusinessConfig,
	options?: { openQuestion?: boolean; text?: boolean },
): string[] {
	const name = spokenBusinessName(config);
	const sentences = [
		config.disclosure.ai_disclosure_text,
		thanks(name, options?.text ?? false),
	];
	// A typed conversation has no recording: its words are the messages themselves.
	if (config.disclosure.recording_enabled && options?.text !== true) {
		sentences.push(
			config.disclosure.recording_notice_text ?? LINES.default_recording_notice,
		);
	}
	if (options?.openQuestion ?? true) sentences.push(LINES.open_question);
	return sentences;
}

function thanks(name: string | undefined, text: boolean): string {
	if (text)
		return name === undefined
			? LINES.thanks_text_unnamed
			: LINES.thanks_text_named(name);
	return name === undefined ? LINES.thanks_unnamed : LINES.thanks_named(name);
}
