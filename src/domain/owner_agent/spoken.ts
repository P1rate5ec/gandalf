import { visibleJson } from "./canonical.js";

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

const MAX_FIELD = 250;
const MAX_FIELDS = 1000;

function field(name: string, value: unknown): string {
	const text = visibleJson(
		typeof value === "string" ? value : JSON.stringify(value),
	);
	const said =
		text.length <= MAX_FIELD
			? text
			: `${text.slice(0, MAX_FIELD)}, cut: it is ${text.length} characters, all of it on your page`;
	return `${name.replaceAll("_", " ")}: ${said}.`;
}

/** The code's summary, then every field of the exact payload. No model's words about it. */
export function speakRequest(
	who: string,
	summary: string,
	payload_text: string,
): string {
	let fields: string[];
	try {
		fields = Object.entries(
			JSON.parse(payload_text) as Record<string, unknown>,
		).map(([name, value]) => field(name, value));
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
	return `${who} wants to ${summary}.${said}${more} Do you approve?`;
}
