/**
 * Removes token and key shapes from text before it reaches the model, the record or a log
 * (invariant 6). A second line: the sandbox and the path rules keep secret files unread. It
 * knows shapes, not meanings, so an unmarked random password is not found.
 */
export const SECRET_MARK = "[secret removed]";

const SHAPES: readonly RegExp[] = [
	/-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----[\s\S]{0,20000}?(?:-----END [A-Z ]{0,30}PRIVATE KEY-----|$)/g,
	/\b(?:sk|pk|rk)[-_](?:[A-Za-z0-9]+[-_])*[A-Za-z0-9_-]{20,}/g,
	/\bgh[pousr]_[A-Za-z0-9]{20,}/g,
	/\bgithub_pat_[A-Za-z0-9_]{20,}/g,
	/\bglpat-[A-Za-z0-9_-]{16,}/g,
	/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
	/\bxox[abprs]-[A-Za-z0-9-]{16,}/g,
	/\bAIza[A-Za-z0-9_-]{30,}/g,
	/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g,
	// A password inside a connection address.
	/\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@]{1,100}:[^\s/@]{1,200}@/gi,
	/\b[A-Z0-9_]{0,40}(?:API_?KEY|SECRET|TOKEN|PASSWORD|PASSWD)\s*[=:]\s*["']?[^\s"']{12,}/g,
	/\bAuthorization:\s*(?:Bearer|Basic)\s+\S{8,}/gi,
];

export function redactSecrets(input: string): {
	text: string;
	redactions: number;
} {
	let text = input;
	let redactions = 0;
	for (const shape of SHAPES)
		text = text.replace(shape, () => {
			redactions++;
			return SECRET_MARK;
		});
	return { text, redactions };
}
