import type { CallDocuments } from "../port.js";

/*
 * TwiML as text. Attributes and their meaning, read 2026-11-24:
 * https://www.twilio.com/docs/voice/twiml/connect/conversationrelay (url, dtmfDetection,
 * interruptible, partialPrompts, Parameter), /dial and /number (action, timeout, statusCallback,
 * statusCallbackEvent), /record (action, maxLength, playBeep, recordingStatusCallback).
 */

/** Characters XML 1.0 does not allow at all. */
const isXmlChar = (char: string): boolean => {
	const code = char.codePointAt(0) ?? 0;
	return (
		code === 0x9 ||
		code === 0xa ||
		code === 0xd ||
		(code >= 0x20 && code <= 0xd7ff) ||
		(code >= 0xe000 && code <= 0xfffd) ||
		code >= 0x10000
	);
};

const ENTITIES: Readonly<Record<string, string>> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&apos;",
};

/** Text for an element or an attribute: escaped, with anything XML cannot hold removed. */
export function xml(text: string): string {
	let out = "";
	for (const char of text) if (isXmlChar(char)) out += ENTITIES[char] ?? char;
	return out;
}

const attributes = (
	values: Readonly<Record<string, string | undefined>>,
): string =>
	Object.entries(values)
		.filter(([, value]) => value !== undefined)
		.map(([name, value]) => ` ${name}="${xml(value ?? "")}"`)
		.join("");

const response = (inside: string): string =>
	`<?xml version="1.0" encoding="UTF-8"?><Response>${inside}</Response>`;

const E164 = /^\+[1-9]\d{6,14}$/;

export const twiml: CallDocuments = {
	relay(input) {
		const relay = attributes({
			url: input.socket_url,
			language: input.language,
			ttsProvider: input.tts_provider,
			voice: input.voice,
			interruptible: "any",
			dtmfDetection: "true",
			partialPrompts: "true",
			profanityFilter: "false",
		});
		// No welcomeGreeting: the greeting and the AI disclosure are the brain's own words.
		return response(
			`<Connect${attributes({ action: input.action_url, method: "POST" })}><ConversationRelay${relay}><Parameter${attributes({ name: "ticket", value: input.ticket })}/></ConversationRelay></Connect>`,
		);
	},
	dial(input) {
		if (!E164.test(input.number))
			throw new TypeError("a dialled number must be E.164");
		const dial = attributes({
			action: input.action_url,
			method: "POST",
			timeout: String(input.timeout_seconds),
		});
		const number = attributes({
			statusCallback: input.answered_url,
			statusCallbackEvent: "answered",
			statusCallbackMethod: "POST",
		});
		return response(
			`<Dial${dial}><Number${number}>${xml(input.number)}</Number></Dial>`,
		);
	},
	message(input) {
		const said = `<Say>${xml(input.text)}</Say>`;
		const voicemail = input.voicemail;
		if (voicemail === undefined) return response(`${said}<Hangup/>`);
		const record = attributes({
			action: voicemail.action_url,
			method: "POST",
			maxLength: String(voicemail.max_seconds),
			playBeep: "true",
			timeout: "5",
			recordingStatusCallback: voicemail.recorded_url,
			recordingStatusCallbackMethod: "POST",
		});
		return response(`${said}<Record${record}/><Hangup/>`);
	},
	hangup: () => response("<Hangup/>"),
	empty: () => response(""),
};
