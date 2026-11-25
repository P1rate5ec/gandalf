/**
 * L-18: a caller who says they dialled the wrong number, and nothing else. Pure; whole utterance
 * only, so "wrong number? no, I need a roof" is an ordinary call.
 */
const LEAD =
	"(?:oh|ah|um|uh|no|sorry|im sorry|my bad|oops|excuse me|apologies|hello|hi|i think|i guess|looks like|i must)";
const CORE =
	"(?:(?:i|ive|i have|have|you have|youve|got|i got|its|it is|this is|thats|that is)\\s+)*(?:must\\s+)?(?:have\\s+)?(?:dialled|dialed|called|got|reached)?\\s*(?:the|a)?\\s*wrong number";
const TAIL =
	"(?:sorry|so sorry|im sorry|thank you|thanks|bye|goodbye|bye bye|my bad|never mind|nevermind|about that|to bother you|for bothering you|have a good day|have a good one)";
const WRONG_NUMBER = new RegExp(
	`^(?:${LEAD}\\s+)*${CORE}(?:\\s+${TAIL})*$`,
	"u",
);

export function saysWrongNumber(text: string): boolean {
	return WRONG_NUMBER.test(
		text
			.normalize("NFKC")
			.toLowerCase()
			.replace(/['’]/gu, "")
			.replace(/[^\p{L}\p{N}]+/gu, " ")
			.trim(),
	);
}
