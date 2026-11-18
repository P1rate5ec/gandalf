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
//
// Sweep SB-3: the token types, the error and the fixed tables are in lexer_tables.ts, and the
// reading of `/` and `{` in lexer_slash.ts; split for size, no change of behaviour.

import { slashRules } from "./lexer_slash.js";
import {
	type Ambiguity,
	CONTROL_WORDS,
	type Context,
	ID_PART,
	ID_START,
	isLineTerminator,
	isWhitespace,
	LexError,
	type Lexed,
	NUMBER,
	PUNCTUATORS,
	type Token,
	type TokenizeOptions,
} from "./lexer_tables.js";

export {
	type Ambiguity,
	LexError,
	type Lexed,
	type Token,
	type TokenizeOptions,
	type TokenKind,
} from "./lexer_tables.js";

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
	const { slashReading, braceIsBlock } = slashRules(tokens, () => newline);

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
