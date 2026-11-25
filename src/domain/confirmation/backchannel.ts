import { normalizeReply } from "./reply.js";

/**
 * The sounds a listener makes while the other person is still talking ("mm-hm", "okay"): they say
 * "go on", not "yes". A word that is itself an answer ("yes", "yeah", "sure") is not one. Whole words, lower case, letters only ("mm-hm" is "mm hm").
 */
export const BACKCHANNEL_WORDS: readonly string[] = [
	"mm",
	"mmm",
	"hm",
	"hmm",
	"mhm",
	"mmhm",
	"uh",
	"huh",
	"uhhuh",
	"ah",
	"aha",
	"ok",
	"okay",
	"right",
	"alright",
];
const WORDS: ReadonlySet<string> = new Set(BACKCHANNEL_WORDS);
const MAX_WORDS = 4;

/** At most four words, every one of them a backchannel; a question never is one. */
export function isBackchannel(text: string): boolean {
	if (text.normalize("NFKC").includes("?")) return false;
	const words = text
		.normalize("NFKC")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim()
		.split(" ");
	return (
		words[0] !== "" &&
		words.length <= MAX_WORDS &&
		words.every((word) => WORDS.has(word)) &&
		// "uh uh" is a no in some voices; it is never taken as "go on".
		!/^uh uh$/.test(words.join(" ")) &&
		normalizeReply(text) !== ""
	);
}
