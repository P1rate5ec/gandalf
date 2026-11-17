/**
 * A plain-text cross-check for JSX files (D-030, BC-6). JSX text is not JavaScript, so the
 * lexer can misread an apostrophe in it as the start of a string and swallow real code. Each
 * code-shaped match of a stateless pattern (an import, from "x", require(, createRequire,
 * eval(, Function() must sit where the lexer saw a code word, or the file is refused. Not used
 * for other files: there the regex-or-division ambiguity is explored both ways instead, and
 * prose in comments may freely mention imports.
 */

const WS = String.raw`(?:\s|/\*(?:[^*]|\*(?!/))*\*/|//[^\n\r]*[\n\r])*`;
const QUOTED = String.raw`(["'])(?:(?!\1)[^\n\r\\]|\\.)*\1`;
function word(w: string): string {
	return [...w]
		.map((ch) => {
			const hex = (ch.codePointAt(0) as number).toString(16);
			const cls = (h: string) =>
				[...h]
					.map((d) => (/[a-f]/.test(d) ? `[${d}${d.toUpperCase()}]` : d))
					.join("");
			return `(?:${ch.replace(/[$]/g, "\\$")}|\\\\u${cls(hex.padStart(4, "0"))}|\\\\u\\{0*${cls(hex)}\\})`;
		})
		.join("");
}
const B = String.raw`(?<![\p{ID_Continue}$])`;
const E = String.raw`(?![\p{ID_Continue}$\\])`;
const CODE_SHAPED: ReadonlyArray<readonly [string, RegExp]> = [
	["from", new RegExp(`${B}${word("from")}${E}${WS}${QUOTED}`, "gu")],
	[
		"import",
		new RegExp(`${B}${word("import")}${E}${WS}(?:${QUOTED}|\\(|\\.)`, "gu"),
	],
	["require", new RegExp(`${B}${word("require")}${E}${WS}[(.]`, "gu")],
	["createRequire", new RegExp(`${B}${word("createRequire")}${E}`, "gu")],
	["eval", new RegExp(`${B}${word("eval")}${E}${WS}\\(`, "gu")],
	["Function", new RegExp(`${B}${word("Function")}${E}${WS}\\(`, "gu")],
];

/** The first code-shaped match the lexer did not read as code, or undefined. */
export function crossCheck(
	source: string,
	codeWords: ReadonlyMap<number, string>,
): { readonly offset: number; readonly message: string } | undefined {
	for (const [expected, pattern] of CODE_SHAPED) {
		for (const match of source.matchAll(pattern)) {
			if (codeWords.get(match.index) === expected) continue;
			return {
				offset: match.index,
				message: `a plain-text scan reads "${match[0].slice(0, 40)}" as code but the lexer read it as text; rewrite it so the checker can read it`,
			};
		}
	}
	return undefined;
}
