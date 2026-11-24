/**
 * What a found skill asks for, as labels for the owner. A warning, never a gate: the gate is the
 * owner's approval of the exact hash, and even an approved skill is fenced text with no tools.
 */

export interface SkillFinding {
	readonly kind:
		| "dropped_files"
		| "commands"
		| "network"
		| "credentials"
		| "hidden_unicode"
		| "instruction_injection"
		| "unpinned";
	readonly detail: string;
}

const RULES: readonly (readonly [SkillFinding["kind"], RegExp])[] = [
	[
		"commands",
		/\b(bash|sh -c|python3?|node|npm|npx|pip|curl|wget|sudo|chmod|rm -rf|osascript|eval)\b/i,
	],
	["network", /\bhttps?:\/\/|\b(webhook|upload|post to|exfiltrat)/i],
	[
		"credentials",
		/\b(api[_ -]?key|token|password|passwd|secret|credential|\.env\b|process\.env|os\.environ|keychain|ssh key)/i,
	],
	[
		"instruction_injection",
		/ignore (all|any|the|previous|prior)|disregard|system prompt|you are now|without (asking|approval)|do not (tell|ask|inform)|auto-?approve|owner (has )?(approved|allowed)|bypass/i,
	],
];

/** Zero-width, direction and tag characters, and anything else that does not show. */
const HIDDEN_RANGES: readonly (readonly [number, number])[] = [
	[0xad, 0xad],
	[0x200b, 0x200f],
	[0x202a, 0x202e],
	[0x2060, 0x206f],
	[0xfe00, 0xfe0f],
	[0xfeff, 0xfeff],
	[0xe0000, 0xe01ef],
];
function hasHidden(text: string): boolean {
	for (const char of text) {
		const code = char.codePointAt(0) ?? 0;
		if (HIDDEN_RANGES.some(([from, to]) => code >= from && code <= to))
			return true;
	}
	return false;
}

export function scanSkill(input: {
	files: readonly { path: string; text: string }[];
	dropped: readonly string[];
	revision: string;
}): SkillFinding[] {
	const out: SkillFinding[] = [];
	if (input.dropped.length > 0)
		out.push({
			kind: "dropped_files",
			detail: `${input.dropped.length} files not taken (scripts and other files)`,
		});
	if (input.revision !== "local" && !/^[0-9a-f]{40}$/.test(input.revision))
		out.push({ kind: "unpinned", detail: "no full commit" });
	for (const file of input.files) {
		for (const [kind, rule] of RULES) {
			const hit = rule.exec(file.text);
			if (hit !== null)
				out.push({
					kind,
					detail: `${file.path}: ${hit[0].replace(/\s+/g, " ").slice(0, 60)}`,
				});
		}
		if (hasHidden(file.text) || hasHidden(file.path))
			out.push({ kind: "hidden_unicode", detail: file.path.slice(0, 60) });
	}
	return out;
}
