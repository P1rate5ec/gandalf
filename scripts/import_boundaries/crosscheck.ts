/**
 * A plain-text scan for code-shaped text (D-030, BC-6; review BR-4, BR-8). It is stateless, so
 * no misreading can hide anything from it; it is also blind to context, so a match may be prose.
 * Two uses:
 *
 * - JSX files: JSX text is not JavaScript, so the lexer can take an apostrophe in it for a
 *   string and swallow real code. A code-shaped match where the lexer saw no code word is a
 *   suspect. A code-loading suspect (eval, Function, createRequire, getBuiltinModule,
 *   .constructor, dlopen, process.binding) becomes a finding, because no parser reports those.
 *   An import-shaped suspect is settled by esbuild, which parses JSX as the runtime does; only
 *   when esbuild is not reading (a test of the lexer alone) is it a refusal.
 * - A file the lexer cannot read at all: every code-loading match becomes a finding.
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

export type SuspectKind = "import" | "non-literal-load" | "code-loading";

interface Pattern {
	/** The code word the lexer must have seen at the match for it not to be a suspect. */
	readonly expected: string;
	readonly kind: SuspectKind;
	readonly construct: string;
	readonly pattern: RegExp;
	/** Where the expected word starts inside the match (after a leading `.`). */
	readonly wordAt?: RegExp;
}

const PATTERNS: readonly Pattern[] = [
	{
		expected: "from",
		kind: "import",
		construct: "from",
		pattern: new RegExp(`${B}${word("from")}${E}${WS}${QUOTED}`, "gu"),
	},
	{
		expected: "import",
		kind: "import",
		construct: "import",
		pattern: new RegExp(
			`${B}${word("import")}${E}${WS}(?:${QUOTED}|\\(|\\.)`,
			"gu",
		),
	},
	{
		expected: "require",
		kind: "import",
		construct: "require",
		pattern: new RegExp(`${B}${word("require")}${E}${WS}[(.]`, "gu"),
	},
	{
		expected: "createRequire",
		kind: "non-literal-load",
		construct: "createRequire",
		pattern: new RegExp(`${B}${word("createRequire")}${E}`, "gu"),
	},
	{
		expected: "getBuiltinModule",
		kind: "non-literal-load",
		construct: "getBuiltinModule",
		pattern: new RegExp(`${B}${word("getBuiltinModule")}${E}`, "gu"),
	},
	{
		expected: "eval",
		kind: "code-loading",
		construct: "eval",
		pattern: new RegExp(`${B}${word("eval")}${E}${WS}[(:]`, "gu"),
	},
	{
		expected: "Function",
		kind: "code-loading",
		construct: "Function",
		pattern: new RegExp(`${B}${word("Function")}${E}${WS}[(:]`, "gu"),
	},
	{
		expected: "constructor",
		kind: "code-loading",
		construct: ".constructor",
		pattern: new RegExp(`\\.${WS}${word("constructor")}${E}`, "gu"),
		wordAt: new RegExp(word("constructor"), "u"),
	},
	{
		expected: "dlopen",
		kind: "code-loading",
		construct: "dlopen",
		pattern: new RegExp(`${B}${word("dlopen")}${E}`, "gu"),
	},
	{
		expected: "binding",
		kind: "code-loading",
		construct: "process.binding",
		pattern: new RegExp(
			`${B}${word("process")}${WS}\\.${WS}${word("binding")}${E}`,
			"gu",
		),
		wordAt: new RegExp(`${word("binding")}$`, "u"),
	},
];

export interface Suspect {
	readonly offset: number;
	readonly kind: SuspectKind;
	readonly construct: string;
	readonly text: string;
}

/**
 * Code-shaped matches the lexer did not read as code. `codeWords` maps the offset of each word
 * the lexer saw to the word; pass undefined when the lexer could not read the file (every match
 * is then a suspect).
 */
export function crossCheck(
	source: string,
	codeWords: ReadonlyMap<number, string> | undefined,
): Suspect[] {
	const out: Suspect[] = [];
	for (const p of PATTERNS) {
		for (const match of source.matchAll(p.pattern)) {
			const inner = p.wordAt?.exec(match[0]);
			const at = match.index + (inner?.index ?? 0);
			if (codeWords?.get(at) === p.expected) continue;
			out.push({
				offset: match.index,
				kind: p.kind,
				construct: p.construct,
				text: match[0].slice(0, 40),
			});
		}
	}
	return out.sort((a, b) => a.offset - b.offset);
}
