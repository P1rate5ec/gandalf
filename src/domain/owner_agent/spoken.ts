import {
	isReference,
	label,
	NO_CONTEXT,
	type SpeakContext,
	textWords,
	valueWords,
} from "./speak_payload.js";
import { SPOKEN_TOOLS } from "./speak_tools.js";

/**
 * Approvals by voice (the owner's ruling of 2026-11-24: "voice answers always approve actions").
 * Both halves are code: what is said about the exact payload, and whether the reply is a yes.
 */

const YES: ReadonlySet<string> = new Set([
	"yes",
	"yes please",
	"yes do it",
	"yes go ahead",
	"yes approve",
	"yes i approve",
	"yeah",
	"yep",
	"approve",
	"approved",
	"i approve",
	"i approve it",
	"approve it",
	"go ahead",
	"do it",
]);
const NO: ReadonlySet<string> = new Set([
	"no",
	"no thanks",
	"no thank you",
	"nope",
	"refuse",
	"refused",
	"i refuse",
	"decline",
	"declined",
	"dont",
	"dont do it",
	"no dont",
	"no dont do it",
	"do not",
	"do not do it",
	"no do not",
	"cancel",
	"cancel it",
	"stop",
]);

/**
 * The whole utterance must be on the list. Anything else ("yes but", "yes to all", a question,
 * two lines) is unclear, and unclear is asked again, never taken as a yes.
 */
export function readSpokenDecision(
	utterance: string,
): "yes" | "no" | "unclear" {
	const trimmed = utterance.trim();
	if (trimmed.length > 60 || /[\n\r?]/.test(trimmed)) return "unclear";
	const words = trimmed
		.toLowerCase()
		.replace(/['’]/g, "")
		.replace(/[.,!]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	if (!/^[a-z ]+$/.test(words)) return "unclear";
	if (YES.has(words)) return "yes";
	return NO.has(words) ? "no" : "unclear";
}

const MAX_FIELDS = 1100;
const MAX_LEAD = 200;

export interface SpokenCall {
	/** The tool's name. */
	readonly action: string;
	/** The code's one line about it. */
	readonly summary: string;
	readonly payload_text: string;
}

/** A campaign's hash: the campaign is said by its id; the hash names nothing more. */
const CAMPAIGN_HASH_IN: ReadonlySet<string> = new Set([
	"start_campaign",
	"cancel_campaign",
]);

/** Their line repeats the JSON of a field that is said in words after it. */
const JSON_IN_LINE: ReadonlySet<string> = new Set([
	"confirm_fact",
	"set_follow_up_setting",
]);

function lead(call: SpokenCall, ctx: SpeakContext): string {
	const said = textWords(
		(JSON_IN_LINE.has(call.action)
			? call.summary.replace(/ (?:as|to) [[{"].*$/s, "")
			: call.summary
		).replace(/(?<=[a-z0-9])_(?=[a-z0-9])/g, " "),
		ctx,
		MAX_LEAD,
	);
	return said === "" ? "do something" : said;
}

function fieldsOf(call: SpokenCall, ctx: SpeakContext): string[] {
	const payload = JSON.parse(call.payload_text) as Record<string, unknown>;
	const named =
		typeof payload.currency === "string" ? payload.currency : undefined;
	const records = Object.values(payload).flatMap((value) =>
		isReference(value) ? [ctx.records.get(value)] : [],
	);
	const currency =
		named ??
		records.find((r) => r?.currency !== undefined)?.currency ??
		ctx.currency;
	const said: string[] = [];
	let unnamed = false;
	let money = false;
	const speak = (key: string, name: string): void => {
		const value = payload[key];
		const words = valueWords(key, value, ctx, currency);
		if (words === undefined) {
			// The fingerprint of words that are said themselves names nothing more.
			if (
				key !== "payload_sha256" &&
				!(key === "content_sha256" && CAMPAIGN_HASH_IN.has(call.action))
			)
				unnamed = true;
			return;
		}
		if (/_(minor|cents)$/.test(key) && value !== null) money = true;
		if (key === "facts" || key === "categories") money = true;
		said.push(`${name}: ${words}.`.replace(/([.!?])\.$/, "$1"));
	};
	const order = SPOKEN_TOOLS[call.action] ?? [];
	const done = new Set<string>(["currency"]);
	for (const [key, name] of order)
		if (key in payload) {
			done.add(key);
			speak(key, name);
		}
	for (const key of Object.keys(payload))
		if (!done.has(key)) speak(key, label(key));
	// Said with each amount already; alone it is a field like any other.
	if (!money && "currency" in payload) speak("currency", "currency");
	if (unnamed) said.push("Which record exactly is on your page.");
	return said;
}

/** The code's summary, then every field of the exact payload in words. No model's words about it. */
export function speakRequest(
	who: string,
	call: SpokenCall,
	ctx: SpeakContext = NO_CONTEXT,
): string {
	let fields: string[];
	try {
		fields = fieldsOf(call, ctx);
	} catch {
		fields = ["The details are on your page."];
	}
	let said = "";
	let left = 0;
	for (const part of fields) {
		if (said.length + part.length > MAX_FIELDS) left++;
		else said += ` ${part}`;
	}
	const more = left === 0 ? "" : ` ${left} more details are on your page.`;
	return `${textWords(who, ctx, 80)} wants to ${lead(call, ctx)}.${said}${more} Do you approve?`;
}
