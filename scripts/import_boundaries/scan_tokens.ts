import type { Token } from "./lexer.js";

/*
 * Reading a token list by position, for the scan (split out of scan.ts, sweep SB-3; no change of
 * behaviour): what a word at index k is (a property, an object key, a destructured name, a
 * method definition) and what a call there passes; and the line of an offset. See scan.ts.
 */

export const GLOBAL_OBJECTS = new Set([
	"globalThis",
	"global",
	"window",
	"self",
]);
const MEMBER_MODIFIERS = new Set([
	"async",
	"static",
	"public",
	"private",
	"protected",
	"readonly",
	"override",
	"get",
	"set",
	"abstract",
	"declare",
]);

export const isPunct = (t: Token | undefined, ...values: string[]): boolean =>
	t?.kind === "punct" && values.includes(t.value);
export const isWord = (t: Token | undefined, ...values: string[]): boolean =>
	t?.kind === "word" && values.includes(t.value);
export const literal = (t: Token | undefined): string | undefined =>
	t?.kind === "string" || (t?.kind === "template" && t.part === "full")
		? t.value
		: undefined;

/** The 1-based line of an offset in `source` (lines end at \n, \r\n or \r). */
export function lineIndex(source: string): (offset: number) => number {
	const starts = [0];
	for (let i = 0; i < source.length; i++) {
		const c = source[i];
		if (c === "\n" || (c === "\r" && source[i + 1] !== "\n"))
			starts.push(i + 1);
	}
	return (offset) => {
		let lo = 0;
		let hi = starts.length - 1;
		while (lo < hi) {
			const mid = (lo + hi + 1) >> 1;
			if ((starts[mid] as number) <= offset) lo = mid;
			else hi = mid - 1;
		}
		return lo + 1;
	};
}

/** The position helpers over one token list. */
export function tokenReader(tokens: readonly Token[]) {
	const at = (k: number): Token | undefined => tokens[k];
	const isProperty = (k: number): boolean => isPunct(at(k - 1), ".", "?.");
	const matchParen = (open: number): number => {
		let depth = 0;
		for (let k = open; k < tokens.length; k++) {
			const t = at(k);
			if (isPunct(t, "(")) depth++;
			else if (isPunct(t, ")") && --depth === 0) return k;
		}
		return tokens.length;
	};
	/** `name(...) {` or `name(...): T` on one line, where a class or object member may start. */
	const isMemberDefinition = (k: number): boolean => {
		if (!isPunct(at(k + 1), "(")) return false;
		const after = at(matchParen(k + 1) + 1);
		if (after === undefined || after.newlineBefore || !isPunct(after, "{", ":"))
			return false;
		const prev = at(k - 1);
		const memberStart = (t: Token | undefined) =>
			t === undefined ||
			isPunct(t, "{", "}", ";", ",") ||
			(t.kind === "word" && MEMBER_MODIFIERS.has(t.value));
		// `*name()` is a generator method only where a member starts (not `2 * import(x)`).
		if (isPunct(prev, "*")) return memberStart(at(k - 2));
		return memberStart(prev);
	};
	/** `name:` or `name?:` as an object key, type member or parameter. */
	const isKey = (k: number): boolean => {
		const next = at(k + 1);
		const colon =
			isPunct(next, ":") || (isPunct(next, "?") && isPunct(at(k + 2), ":"));
		const prev = at(k - 1);
		return (
			colon &&
			(isPunct(prev, "{", ",", ";", "}", "(") ||
				(prev?.kind === "word" && MEMBER_MODIFIERS.has(prev.value)))
		);
	};
	/** `name: value` where the value is a name or a pattern (not a type: no `?:`). */
	const isAliasKey = (k: number): boolean => {
		if (!isKey(k) || !isPunct(at(k + 1), ":")) return false;
		const value = at(k + 2);
		return value?.kind === "word" || isPunct(value, "{", "[");
	};
	/** `{ name }`, `{ name = x }` or `{ name as x }`: shorthand, a default, or a named import. */
	const isShorthand = (k: number): boolean =>
		isPunct(at(k - 1), "{", ",") &&
		(isPunct(at(k + 1), ",", "}", "=") || isWord(at(k + 1), "as"));
	/** `{ ... } = <word>` for the braces around the token at k: the object destructured. */
	const destructured = (k: number): string | undefined => {
		let depth = 0;
		for (let j = k; j < tokens.length; j++) {
			const t = at(j);
			if (isPunct(t, "{", "(", "[")) depth++;
			else if (isPunct(t, "}", ")", "]") && --depth < 0) {
				const source = isPunct(at(j + 1), "=") ? at(j + 2) : undefined;
				return source?.kind === "word" ? source.value : undefined;
			}
		}
		return undefined;
	};
	/** `{ eval: run } = globalThis`: a destructuring alias, which takes the value out. */
	const isDestructuredAlias = (k: number): boolean =>
		isAliasKey(k) && destructured(k) !== undefined;
	/** The callee of the call a string at k is a direct argument of (`f("x")`, `f(a, "x")`). */
	const calleeOf = (k: number): string | undefined => {
		if (!isPunct(at(k - 1), "(", ",")) return undefined;
		let depth = 0;
		for (let j = k - 1; j >= 0 && k - j < 200; j--) {
			const t = at(j);
			if (isPunct(t, ")", "]", "}")) depth++;
			else if (isPunct(t, "(", "[", "{")) {
				if (depth-- > 0) continue;
				if (!isPunct(t, "(")) return undefined;
				const name = at(j - 1);
				return name?.kind === "word" ? name.value : undefined;
			}
		}
		return undefined;
	};
	/** A literal argument `( "x" )` or `( "x", ...)` starting at the `(` at k. */
	const literalCall = (k: number): string | undefined => {
		if (!isPunct(at(k), "(")) return undefined;
		const value = literal(at(k + 1));
		return value !== undefined && isPunct(at(k + 2), ")", ",")
			? value
			: undefined;
	};
	return {
		at,
		isProperty,
		isMemberDefinition,
		isKey,
		isAliasKey,
		isShorthand,
		destructured,
		isDestructuredAlias,
		calleeOf,
		literalCall,
	};
}
