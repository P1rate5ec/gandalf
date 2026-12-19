/** Why code screened a call as spam (calls.spam_reason, migration 0034, D-188). */
export const SPAM_REASONS = [
	"blocked_number",
	"repeat_caller",
	"spam_phrase",
] as const;
export type SpamReason = (typeof SPAM_REASONS)[number];
