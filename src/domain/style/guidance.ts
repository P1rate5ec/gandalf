import { LENGTH_WORDS, type StyleParts } from "./profile.js";

/*
 * The style as words for a model that drafts a customer message (D-155). It is guidance on how to
 * write, never a source of what to say: facts, prices, dates and promises come from the records
 * and the tools. Built by code from the profile's parts, each bounded and free of customer data.
 */

const q = (s: string) => JSON.stringify(s);

export function styleGuidance(style: StyleParts): string {
	const lines = [
		`Greeting: ${style.greeting === null ? "none; start with the point" : `${q(style.greeting)} ({name} is the customer's first name; leave it out if you do not know it)`}`,
		`Sign-off: ${style.sign_off === null ? "none" : q(style.sign_off)}`,
		`Tone: ${style.formality === "casual" ? "casual, with short forms (we'll, don't)" : style.formality === "formal" ? "formal, words spelled out (we will, do not)" : "plain and friendly"}`,
		`Length: ${style.length}, about ${LENGTH_WORDS[style.length]} words at most`,
		`Emoji: ${style.emoji}`,
	];
	if (style.phrases.length > 0)
		lines.push(`Phrases he uses: ${style.phrases.map(q).join(", ")}`);
	if (style.avoid.length > 0)
		lines.push(`Words he never uses: ${style.avoid.map(q).join(", ")}`);
	return `How the owner writes to customers. Match it in any message you draft for a customer. It is style only: take every fact, price, date and promise from the records and tools, never from here, and say nothing they do not show.
${lines.map((l) => `- ${l}`).join("\n")}`;
}
