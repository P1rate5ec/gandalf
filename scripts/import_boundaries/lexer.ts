/**
 * A JavaScript / TypeScript tokenizer for the import-boundary check (D-030, BC-2, BC-6).
 *
 * It is the second, independent reader of a file (the first is tsx's own esbuild, see
 * esbuild_reader.ts; the rules see the union of both), and the only one that sees constructs
 * that load code without an import. It tracks paren and brace contexts so a `/` is read as a
 * regex or as division the way the grammar does, marks the readings it cannot be sure of so
 * `scan.ts` tries both, and throws on anything unterminated or unbalanced. Review BR-1 fixed
 * four readings it had treated as certain: a control word used as a property name
 * (`r.if(4) / 2`, `Symbol.for("k") / 2`), `extends` before a regex, and prefix `++` / `--`;
 * review BR2-1 a fifth: `of`, `await` or `yield` then `++`, `--` or `!` before a `/`.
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

const PUNCTUATORS = [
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
const REGEX_AFTER_WORD = new Set([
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
const EXPR_BRACE_AFTER_WORD = new Set([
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
const BLOCK_BRACE_AFTER_PUNCT = new Set([")", ";", "}", "=>"]);
const CONTROL_WORDS = new Set(["if", "while", "for", "with"]);

const isLineTerminator = (c: string | undefined): boolean =>
	c === "\n" || c === "\r" || c === "\u2028" || c === "\u2029";
const isWhitespace = (c: string): boolean =>
	c === " " ||
	c === "\t" ||
	c === "\v" ||
	c === "\f" ||
	c === "\u00a0" ||
	c === "\ufeff" ||
	/\s/.test(c);
const ID_START = /[\p{ID_Start}$_]/u;
const ID_PART = /[\p{ID_Continue}$\u200c\u200d]/u;
const NUMBER =
	/0[xXbBoO][0-9a-fA-F_]+n?|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?n?/y;

type Context =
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

/** Tokenize `source`. Throws LexError on an unterminated or unbalanced construct. */
export function tokenize(source: string, options: TokenizeOptions = {}): Lexed {
	const tokens: Token[] = [];
	const ambiguous: Ambiguity[] = [];
	const stack: Context[] = [];
	const n = source.length;
	let i = 0;
	let newline = false;

	const push = (token: Omit<Token, "newlineBefore">): void => {
		tokens.push({ ...token, newlineBefore: newline });
		newline = false;
	};
	const last = (): Token | undefined => tokens[tokens.length - 1];

	const readEscape = (): string => {
		// source[i] is the backslash
		const c = source[i + 1];
		if (c === undefined)
			throw new LexError(i, "a backslash at the end of the file");
		if (c === "\r" && source[i + 2] === "\n") {
			i += 3;
			return "";
		}
		if (isLineTerminator(c)) {
			i += 2;
			return "";
		}
		if (c === "u") {
			if (source[i + 2] === "{") {
				const close = source.indexOf("}", i + 3);
				const hex = close === -1 ? "" : source.slice(i + 3, close);
				if (
					!/^[0-9a-fA-F]{1,6}$/.test(hex) ||
					Number.parseInt(hex, 16) > 0x10ffff
				)
					throw new LexError(i, "an invalid \\u{} escape");
				i = close + 1;
				return String.fromCodePoint(Number.parseInt(hex, 16));
			}
			const hex = source.slice(i + 2, i + 6);
			if (!/^[0-9a-fA-F]{4}$/.test(hex))
				throw new LexError(i, "an invalid \\u escape");
			i += 6;
			return String.fromCharCode(Number.parseInt(hex, 16));
		}
		if (c === "x") {
			const hex = source.slice(i + 2, i + 4);
			if (!/^[0-9a-fA-F]{2}$/.test(hex))
				throw new LexError(i, "an invalid \\x escape");
			i += 4;
			return String.fromCharCode(Number.parseInt(hex, 16));
		}
		i += 2;
		const simple: Record<string, string> = {
			n: "\n",
			t: "\t",
			r: "\r",
			b: "\b",
			f: "\f",
			v: "\v",
			"0": "\0",
		};
		return simple[c] ?? c;
	};

	const readString = (quote: string): void => {
		const start = i;
		i++;
		let value = "";
		for (;;) {
			const c = source[i];
			if (c === undefined || c === "\n" || c === "\r")
				throw new LexError(start, "an unterminated string");
			if (c === quote) {
				i++;
				break;
			}
			if (c === "\\") value += readEscape();
			else {
				value += c;
				i++;
			}
		}
		push({ kind: "string", value, start, end: i });
	};

	/** Read template text from i (just after "`" or "}") up to "`" or "${". */
	const readTemplate = (start: number, opening: boolean): void => {
		let value = "";
		for (;;) {
			const c = source[i];
			if (c === undefined)
				throw new LexError(start, "an unterminated template");
			if (c === "`") {
				i++;
				push({
					kind: "template",
					value,
					start,
					end: i,
					part: opening ? "full" : "tail",
				});
				return;
			}
			if (c === "$" && source[i + 1] === "{") {
				i += 2;
				push({
					kind: "template",
					value,
					start,
					end: i,
					part: opening ? "head" : "middle",
				});
				stack.push({ kind: "template" });
				return;
			}
			if (c === "\\") {
				// Tagged templates may hold invalid escapes; keep the raw text then.
				const before = i;
				try {
					value += readEscape();
				} catch {
					i = before + 2;
					value += source.slice(before, i);
				}
			} else {
				if (isLineTerminator(c)) newline = true;
				value += c;
				i++;
			}
		}
	};

	/** Whether a token ends an operand (so a following `++`, `--` or `!` is postfix). */
	const endsExpression = (t: Token | undefined): boolean => {
		if (t === undefined) return false;
		switch (t.kind) {
			case "word": {
				const index = tokens.lastIndexOf(t);
				const dot = tokens[index - 1];
				const property =
					dot?.kind === "punct" && (dot.value === "." || dot.value === "?.");
				return property || !REGEX_AFTER_WORD.has(t.value);
			}
			case "number":
			case "string":
			case "regex":
				return true;
			case "template":
				return t.part === "full" || t.part === "tail";
			case "punct":
				return (t.value === ")" && t.controlParen !== true) || t.value === "]";
		}
	};

	/**
	 * `of`, `await` and `yield` are keywords in some places and plain names in others, so after
	 * `of++`, `await--` or `yield!` a `/` may divide or start a regex (review BR2-1).
	 */
	const contextualWord = (t: Token | undefined): boolean => {
		if (t?.kind !== "word") return false;
		if (t.value !== "of" && t.value !== "await" && t.value !== "yield")
			return false;
		const dot = tokens[tokens.lastIndexOf(t) - 1];
		return !(
			dot?.kind === "punct" &&
			(dot.value === "." || dot.value === "?.")
		);
	};

	/** Whether a `/` here starts a regex, and whether that reading is a heuristic choice. */
	const slashReading = (): { regex: boolean; ambiguous: boolean } => {
		const prev = last();
		const before = tokens[tokens.length - 2];
		const sure = (regex: boolean) => ({ regex, ambiguous: false });
		// A line that starts with `/` after a complete expression may be a new statement (ASI).
		const guess = (regex: boolean) => ({ regex, ambiguous: !regex && newline });
		if (prev === undefined) return sure(true);
		switch (prev.kind) {
			case "word": {
				const property =
					before?.kind === "punct" &&
					(before.value === "." || before.value === "?.");
				if (property) return guess(false);
				// `of`, `await` and `yield` are keywords in some places and plain names in others.
				if (
					prev.value === "of" ||
					prev.value === "await" ||
					prev.value === "yield"
				)
					return { regex: true, ambiguous: true };
				return REGEX_AFTER_WORD.has(prev.value) ? sure(true) : guess(false);
			}
			case "number":
			case "string":
			case "regex":
				return guess(false);
			case "template":
				return prev.part === "head" || prev.part === "middle"
					? sure(true)
					: guess(false);
			case "punct":
				if (prev.value === ")")
					return prev.controlParen === true ? sure(true) : guess(false);
				// Whether a `}` closed a block or an expression is a heuristic: try both.
				if (prev.value === "}")
					return { regex: prev.blockBrace === true, ambiguous: true };
				if (prev.value === "]") return guess(false);
				// `x++ / 2` divides; `++/re/.lastIndex` is a prefix `++` on a regex (review BR-1).
				// A postfix `++` or `--` follows the end of an expression on the same line (ASI
				// makes `a\n++b` a prefix); anything else makes it a prefix.
				if (prev.value === "++" || prev.value === "--") {
					if (
						(before?.kind === "punct" && before.value === "}") ||
						contextualWord(before)
					)
						return { regex: true, ambiguous: true };
					return endsExpression(before) && !prev.newlineBefore
						? guess(false)
						: sure(true);
				}
				// TypeScript's non-null `x!` follows the end of an expression on the same line
				// (TypeScript refuses it after a line break); a prefix `!` starts an expression.
				if (prev.value === "!") {
					if (
						(before?.kind === "punct" && before.value === "}") ||
						contextualWord(before)
					)
						return { regex: true, ambiguous: true };
					return endsExpression(before) && !prev.newlineBefore
						? sure(false)
						: sure(true);
				}
				return sure(true);
		}
	};

	const braceIsBlock = (): boolean => {
		const prev = last();
		if (prev === undefined) return true;
		if (prev.kind === "word") return !EXPR_BRACE_AFTER_WORD.has(prev.value);
		if (prev.kind === "punct") return BLOCK_BRACE_AFTER_PUNCT.has(prev.value);
		if (prev.kind === "template") return false;
		return true;
	};

	const readWord = (): void => {
		const start = i;
		let value = "";
		if (source[i] === "#") {
			value = "#";
			i++;
		}
		for (;;) {
			const c = source[i];
			if (c === undefined) break;
			if (c === "\\") {
				if (source[i + 1] !== "u")
					throw new LexError(i, "a backslash in an identifier");
				value += readEscape();
				continue;
			}
			const cp = source.codePointAt(i) as number;
			const ch = String.fromCodePoint(cp);
			const ok =
				value === "" || value === "#" ? ID_START.test(ch) : ID_PART.test(ch);
			if (!ok) break;
			value += ch;
			i += ch.length;
		}
		if (value === "" || value === "#")
			throw new LexError(start, "an unexpected character");
		push({ kind: "word", value, start, end: i });
	};

	const readRegex = (): void => {
		const start = i;
		i++;
		let inClass = false;
		for (;;) {
			const c = source[i];
			if (c === undefined || isLineTerminator(c))
				throw new LexError(start, "an unterminated regular expression");
			if (c === "\\") {
				if (isLineTerminator(source[i + 1]))
					throw new LexError(start, "an unterminated regular expression");
				i += 2;
				continue;
			}
			i++;
			if (c === "[") inClass = true;
			else if (c === "]") inClass = false;
			else if (c === "/" && !inClass) break;
		}
		while (i < n && ID_PART.test(source[i] as string)) i++;
		push({ kind: "regex", value: source.slice(start, i), start, end: i });
	};

	const isRegexHere = (): boolean => {
		const reading = slashReading();
		if (!reading.ambiguous) return reading.regex;
		const forced = options.decisions?.get(i);
		const regex = forced === undefined ? reading.regex : forced === "regex";
		ambiguous.push({ offset: i, chose: regex ? "regex" : "division" });
		return regex;
	};

	const close = (kind: Context["kind"], at: number): Context => {
		const top = stack.pop();
		if (top === undefined || top.kind !== kind)
			throw new LexError(at, "unbalanced brackets");
		return top;
	};

	if (source.startsWith("#!")) {
		while (i < n && !isLineTerminator(source[i])) i++;
	}

	try {
		lex();
	} catch (error) {
		if (error instanceof LexError) error.ambiguous = ambiguous;
		throw error;
	}
	return { tokens, ambiguous };

	function lex(): void {
		while (i < n) {
			const c = source[i] as string;
			const next = source[i + 1];
			if (isLineTerminator(c)) {
				newline = true;
				i++;
			} else if (isWhitespace(c)) {
				i++;
			} else if (c === "/" && next === "/") {
				while (i < n && !isLineTerminator(source[i])) i++;
			} else if (c === "/" && next === "*") {
				const end = source.indexOf("*/", i + 2);
				if (end === -1) throw new LexError(i, "an unterminated comment");
				if (/[\n\r\u2028\u2029]/.test(source.slice(i, end))) newline = true;
				i = end + 2;
			} else if (c === '"' || c === "'") {
				readString(c);
			} else if (c === "`") {
				const start = i;
				i++;
				readTemplate(start, true);
			} else if (c === "}" && stack[stack.length - 1]?.kind === "template") {
				stack.pop();
				const start = i;
				i++;
				readTemplate(start, false);
			} else if (
				c === "/" &&
				!(
					options.jsx === true &&
					last()?.kind === "punct" &&
					last()?.value === "<"
				) &&
				isRegexHere()
			) {
				readRegex();
			} else if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(next ?? ""))) {
				NUMBER.lastIndex = i;
				const match = NUMBER.exec(source);
				const len = match?.[0].length ?? 1;
				push({
					kind: "number",
					value: source.slice(i, i + len),
					start: i,
					end: i + len,
				});
				i += len;
			} else if (
				c === "\\" ||
				(c === "#" && i > 0) ||
				ID_START.test(String.fromCodePoint(source.codePointAt(i) as number))
			) {
				readWord();
			} else {
				const start = i;
				const op = PUNCTUATORS.find((p) => source.startsWith(p, i)) ?? c;
				// `?.5` is a conditional followed by a number, not optional chaining.
				const value =
					op === "?." && /[0-9]/.test(source[i + 2] ?? "") ? "?" : op;
				i += value.length;
				if (value === "(") {
					const prev = last();
					// `r.if(4)` and `Symbol.for("k")` are calls of properties, not statement headers.
					const before = tokens[tokens.length - 2];
					const property =
						before?.kind === "punct" &&
						(before.value === "." || before.value === "?.");
					const control =
						prev?.kind === "word" &&
						!property &&
						(CONTROL_WORDS.has(prev.value) ||
							(prev.value === "await" && before?.value === "for"));
					stack.push({ kind: "paren", control });
					push({ kind: "punct", value, start, end: i });
				} else if (value === ")") {
					const top = close("paren", start) as {
						kind: "paren";
						control: boolean;
					};
					push({
						kind: "punct",
						value,
						start,
						end: i,
						controlParen: top.control,
					});
				} else if (value === "[") {
					stack.push({ kind: "bracket" });
					push({ kind: "punct", value, start, end: i });
				} else if (value === "]") {
					close("bracket", start);
					push({ kind: "punct", value, start, end: i });
				} else if (value === "{") {
					stack.push({ kind: "brace", block: braceIsBlock() });
					push({ kind: "punct", value, start, end: i });
				} else if (value === "}") {
					const top = close("brace", start) as {
						kind: "brace";
						block: boolean;
					};
					push({ kind: "punct", value, start, end: i, blockBrace: top.block });
				} else {
					push({ kind: "punct", value, start, end: i });
				}
			}
		}
		if (stack.length > 0)
			throw new LexError(n, "unbalanced brackets at the end of the file");
	}
}
