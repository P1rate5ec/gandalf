import {
	BLOCK_BRACE_AFTER_PUNCT,
	EXPR_BRACE_AFTER_WORD,
	REGEX_AFTER_WORD,
	type Token,
} from "./lexer_tables.js";

/**
 * How the lexer reads a `/` (regex or division) and a `{` (block or object literal) from the
 * tokens read so far (split out of lexer.ts, sweep SB-3; no change of behaviour). `newline` says
 * whether a line break was read since the last token, at the moment of the question.
 */
export function slashRules(
	tokens: readonly Token[],
	newline: () => boolean,
): {
	slashReading(): { regex: boolean; ambiguous: boolean };
	braceIsBlock(): boolean;
} {
	const last = (): Token | undefined => tokens[tokens.length - 1];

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
		const guess = (regex: boolean) => ({
			regex,
			ambiguous: !regex && newline(),
		});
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

	return { slashReading, braceIsBlock };
}
