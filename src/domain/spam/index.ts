export { SPAM_PHRASES } from "./phrases.js";
export { SPAM_REASONS, type SpamReason } from "./reasons.js";
export {
	SCREENED_CALL_TASKS,
	SPAM_MAX_CALLER_TURNS,
	type SpamScreenInput,
	screenForSpam,
	spamPhrasesIn,
} from "./screen.js";

/** Fixed words for why a call was screened. */
export const SPAM_WORDS = {
	blocked_number: "Spam: a number you blocked.",
	repeat_caller: "Spam: repeated empty calls from one number.",
	spam_phrase: "Spam: a sales or robocall script.",
} as const;
