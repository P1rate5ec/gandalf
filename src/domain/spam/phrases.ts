/*
 * Phrases robocalls and cold sales scripts say (lane leadintake, D-188). Matched as whole words,
 * case and punctuation ignored, like the emergency lexicon. The owner adds his own in
 * `spam.phrases`. A phrase here is never enough by itself: the screen (screen.ts) also needs a
 * short call that left nothing behind, and an emergency always wins.
 */
export const SPAM_PHRASES: readonly string[] = [
	"extended warranty",
	"vehicle warranty",
	"this is a recorded message",
	"this is an automated message",
	"press one to",
	"press 1 to",
	"press nine to",
	"press 9 to",
	"to be removed from our list",
	"do not hang up",
	"final notice",
	"final courtesy call",
	"your google listing",
	"google business listing",
	"your business listing",
	"lower your interest rate",
	"credit card services",
	"merchant services",
	"merchant cash advance",
	"business loan",
	"line of credit",
	"you have been selected",
	"you have won",
	"free cruise",
	"student loan forgiveness",
	"search engine optimization",
	"rank your website",
	"first page of google",
	"health insurance marketplace",
	"medicare benefits",
	"tax debt relief",
];
