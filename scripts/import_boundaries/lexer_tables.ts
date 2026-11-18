/**
 * The lexer's token types, its error, and its fixed tables (split out of lexer.ts, sweep SB-3; no
 * change of behaviour). See lexer.ts.
 */

export type TokenKind =
	| "word"
	| "string"
	| "template"
	| "punct"
	| "regex"
	| "number";

export interface Token {
	readonly kind: TokenKind;
	/** word: the decoded name; string/template: the cooked text; otherwise the source text. */
	readonly value: string;
	readonly start: number;
	readonly end: number;
	readonly newlineBefore: boolean;
	/** Templates: a whole no-substitution template, or the part before/between/after `${}`. */
	readonly part?: "full" | "head" | "middle" | "tail";
	/** `)` that closes the header of `if`, `while`, `for` or `with`. */
	readonly controlParen?: boolean;
	/** `}` that closes a statement block (not an object literal). */
	readonly blockBrace?: boolean;
}

/** A `/` whose reading (regex or division) the lexer chose by heuristic; see `ambiguous`. */
export interface Ambiguity {
	readonly offset: number;
	readonly chose: "regex" | "division";
}

export class LexError extends Error {
	constructor(
		readonly offset: number,
		message: string,
		/** The ambiguous slashes met before the error, so a caller can try the other reading. */
		public ambiguous: readonly Ambiguity[] = [],
	) {
		super(message);
	}
}

export interface Lexed {
	readonly tokens: readonly Token[];
	readonly ambiguous: readonly Ambiguity[];
}

export const PUNCTUATORS = [
	">>>=",
	"...",
	"===",
	"!==",
	"**=",
	"<<=",
	">>=",
	">>>",
	"&&=",
	"||=",
	"??=",
	"=>",
	"==",
	"!=",
	"<=",
	">=",
	"&&",
	"||",
	"??",
	"?.",
	"++",
	"--",
	"+=",
	"-=",
	"*=",
	"%=",
	"&=",
	"|=",
	"^=",
	"**",
	"<<",
	">>",
];

/** Words after which a `/` starts a regular expression. */
export const REGEX_AFTER_WORD = new Set([
	"return",
	"typeof",
	"case",
	"in",
	"of",
	"delete",
	"void",
	"throw",
	"new",
	"else",
	"do",
	"yield",
	"await",
	"instanceof",
	"default",
	// `class extends /re/.constructor {}`: `extends` is followed by an expression (review BR-1).
	"extends",
]);
/** Words after which `{` opens an object literal (an expression), not a block. */
export const EXPR_BRACE_AFTER_WORD = new Set([
	"return",
	"typeof",
	"void",
	"delete",
	"in",
	"of",
	"instanceof",
	"new",
	"yield",
	"await",
	"case",
	"throw",
	"default",
]);
/** Punctuators after which `{` opens a block. */
export const BLOCK_BRACE_AFTER_PUNCT = new Set([")", ";", "}", "=>"]);
export const CONTROL_WORDS = new Set(["if", "while", "for", "with"]);

export const isLineTerminator = (c: string | undefined): boolean =>
	c === "\n" || c === "\r" || c === "\u2028" || c === "\u2029";
export const isWhitespace = (c: string): boolean =>
	c === " " ||
	c === "\t" ||
	c === "\v" ||
	c === "\f" ||
	c === "\u00a0" ||
	c === "\ufeff" ||
	/\s/.test(c);
export const ID_START = /[\p{ID_Start}$_]/u;
export const ID_PART = /[\p{ID_Continue}$\u200c\u200d]/u;
export const NUMBER =
	/0[xXbBoO][0-9a-fA-F_]+n?|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?n?/y;

export type Context =
	| { readonly kind: "paren"; readonly control: boolean }
	| { readonly kind: "bracket" }
	| { readonly kind: "brace"; readonly block: boolean }
	| { readonly kind: "template" };

export interface TokenizeOptions {
	/** In .jsx/.tsx files `</` is a closing tag, never a regex. */
	readonly jsx?: boolean;
	/** Readings forced at ambiguous slashes (by offset), to explore the other branch. */
	readonly decisions?: ReadonlyMap<number, "regex" | "division">;
}
