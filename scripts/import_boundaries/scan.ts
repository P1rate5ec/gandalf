/**
 * What a source file loads (D-030, BC-2): every module reference, every construct that loads
 * code the graph cannot see, and every string literal (for the evals data-folder rule).
 *
 * This is the lexer's reading (the second reader; readers.ts joins it with esbuild's). A file
 * the lexer cannot read throws ScanError. The one place where JavaScript's lexical grammar
 * needs parser context, a `/` that may be a regex or a division, is explored both ways wherever
 * the lexer's choice is a heuristic (see `Ambiguity`), and the references of every reading that
 * lexes cleanly are united. JSX text has no such guarantee, so .jsx/.tsx files are also compared
 * with a plain-text scan (crosscheck.ts). Code-loading names are flagged wherever they are not a
 * plain property read: destructured (`{ eval: run } = globalThis`), imported by name, or read as
 * a value (review BR-4, BR-7).
 */
import { crossCheck, type Suspect } from "./crosscheck.js";
import { type Ambiguity, LexError, type Token, tokenize } from "./lexer.js";
import { COMPUTED_WORDS, type LoadingWordName } from "./loading_words.js";

/** The words the scan acts on: the shared table's, and the two of import statements. */
type ScanWord = LoadingWordName | "export" | "from";

export type RefForm =
	| "import"
	| "export-from"
	| "import-equals"
	| "dynamic-import"
	| "require"
	| "require-resolve"
	| "import-meta-resolve"
	| "reference-path"
	| "reference-types";

export interface ModuleRef {
	readonly form: RefForm;
	readonly specifier: string;
	readonly offset: number;
	readonly line: number;
	/** Only types are named (`import type`, `typeof import()`, `reference types`). */
	readonly typeOnly: boolean;
}

export interface Finding {
	/** `non-literal-load` anywhere under src/; `code-loading` refused in the public closure. */
	readonly kind: "non-literal-load" | "code-loading";
	readonly construct: string;
	readonly line: number;
	/** The full reason, when the construct alone does not say it (the esbuild-output scan). */
	readonly note?: string;
	/** Found by the esbuild-output word scan (a named exception may apply; rules.ts). */
	readonly printed?: true;
}

export interface StringLiteral {
	readonly value: string;
	readonly line: number;
	readonly template: boolean;
	/** The function a string is passed to directly (`join(root, "x")` gives `join`). */
	readonly callee?: string;
}

export interface SourceScan {
	readonly refs: readonly ModuleRef[];
	readonly findings: readonly Finding[];
	readonly strings: readonly StringLiteral[];
	/** Whether the lexer read the file itself (no refusal, the ambiguity cap not reached). */
	readonly lexerRead?: boolean;
	/** Why the lexer did not read the file (when it was reading and refused it). */
	readonly lexerProblem?: string;
	/** Every word the printed-output scan found in the file, before the readers' findings are joined. */
	readonly printedWords?: readonly string[];
	/** JSX files read with `crossCheck: "report"`: code-shaped text the lexer read as text. */
	readonly suspects?: readonly (Suspect & { readonly line: number })[];
}

export class ScanError extends Error {
	constructor(
		readonly line: number,
		message: string,
	) {
		super(message);
	}
}

/** At most this many readings of a file's ambiguous slashes are tried. */
const MAX_READINGS = 64;
const GLOBAL_OBJECTS = new Set(["globalThis", "global", "window", "self"]);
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

const isPunct = (t: Token | undefined, ...values: string[]): boolean =>
	t?.kind === "punct" && values.includes(t.value);
const isWord = (t: Token | undefined, ...values: string[]): boolean =>
	t?.kind === "word" && values.includes(t.value);
const literal = (t: Token | undefined): string | undefined =>
	t?.kind === "string" || (t?.kind === "template" && t.part === "full")
		? t.value
		: undefined;

function extract(
	tokens: readonly Token[],
	lineOf: (offset: number) => number,
	sink: {
		refs: Map<string, ModuleRef>;
		findings: Map<string, Finding>;
		strings: Map<number, StringLiteral>;
	},
): void {
	const at = (k: number): Token | undefined => tokens[k];
	const isProperty = (k: number): boolean => isPunct(at(k - 1), ".", "?.");
	const addRef = (
		form: RefForm,
		specifier: string,
		token: Token,
		typeOnly: boolean,
	) => {
		const ref = {
			form,
			specifier,
			offset: token.start,
			line: lineOf(token.start),
			typeOnly,
		};
		sink.refs.set(`${token.start}\0${specifier}`, ref);
	};
	const addFinding = (
		kind: Finding["kind"],
		construct: string,
		token: Token,
	) => {
		sink.findings.set(`${token.start}\0${kind}`, {
			kind,
			construct,
			line: lineOf(token.start),
		});
	};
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
	const COMPARISON = ["===", "!==", "==", "!="];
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

	let statement: "import" | "export" | undefined;
	let typeOnly = false;
	for (let k = 0; k < tokens.length; k++) {
		const t = at(k) as Token;
		if (t.kind === "string" || t.kind === "template") {
			const callee = calleeOf(k);
			sink.strings.set(t.start, {
				value: t.value,
				line: lineOf(t.start),
				template: t.kind === "template",
				...(callee !== undefined ? { callee } : {}),
			});
			// `x["eval"]` is `x.eval`, wherever it is (review BR2-2: `globalThis["Function"]`).
			const computed = COMPUTED_WORDS.get(t.value);
			if (
				t.kind === "string" &&
				computed !== undefined &&
				isPunct(at(k - 1), "[") &&
				isPunct(at(k + 1), "]")
			)
				addFinding(computed, `[${JSON.stringify(t.value)}]`, t);
			continue;
		}
		if (t.kind === "punct") {
			if (t.value === ";") {
				statement = undefined;
				typeOnly = false;
			}
			continue;
		}
		if (t.kind !== "word") continue;
		const next = at(k + 1);
		// Typed by the shared table: a case for a word it does not hold does not compile.
		switch (t.value as ScanWord) {
			case "import": {
				if (isProperty(k)) break;
				if (next?.kind === "string") {
					addRef("import", next.value, t, false);
				} else if (isPunct(next, "(")) {
					const value = literalCall(k + 1);
					if (value !== undefined)
						addRef("dynamic-import", value, t, isWord(at(k - 1), "typeof"));
					else if (!isMemberDefinition(k))
						addFinding("non-literal-load", "import(<expression>)", t);
				} else if (isPunct(next, ".") && isWord(at(k + 2), "meta")) {
					if (isPunct(at(k + 3), "[")) {
						addFinding("non-literal-load", "import.meta[<expression>]", t);
					} else if (isPunct(at(k + 3), ".") && isWord(at(k + 4), "resolve")) {
						const value = literalCall(k + 5);
						if (value !== undefined)
							addRef("import-meta-resolve", value, t, false);
						else
							addFinding(
								"non-literal-load",
								"import.meta.resolve(<expression>)",
								t,
							);
					}
				} else {
					statement = "import";
					typeOnly =
						isWord(next, "type") &&
						!isWord(at(k + 2), "from") &&
						!isPunct(at(k + 2), ",", "=");
				}
				break;
			}
			case "export":
				if (isProperty(k)) break;
				statement = "export";
				typeOnly = isWord(next, "type") && isPunct(at(k + 2), "{", "*");
				break;
			case "from":
				if (!isProperty(k) && next?.kind === "string") {
					addRef(
						statement === "export" ? "export-from" : "import",
						next.value,
						next,
						typeOnly,
					);
					statement = undefined;
					typeOnly = false;
				}
				break;
			case "require": {
				if (isProperty(k)) {
					if (isPunct(next, "(")) {
						const value = literalCall(k + 1);
						if (value !== undefined) addRef("require", value, t, false);
						else addFinding("non-literal-load", ".require(<expression>)", t);
					} else if (isWord(at(k - 2), "module", "mainModule")) {
						addFinding("non-literal-load", "module.require", t);
					}
					break;
				}
				if (isDestructuredAlias(k)) {
					addFinding("non-literal-load", "require taken out of an object", t);
					break;
				}
				if (isKey(k)) break;
				// `require.main === module` compares; `require.main.require(x)` would load.
				if (
					isPunct(next, ".") &&
					isWord(at(k + 2), "main") &&
					!isPunct(at(k + 3), ".", "?.", "[", "(")
				)
					break;
				if (isPunct(next, "(")) {
					const value = literalCall(k + 1);
					const importEquals =
						isPunct(at(k - 1), "=") &&
						at(k - 2)?.kind === "word" &&
						(isWord(at(k - 3), "import") ||
							(isWord(at(k - 3), "type") && isWord(at(k - 4), "import")));
					if (value !== undefined)
						addRef(importEquals ? "import-equals" : "require", value, t, false);
					else if (!isMemberDefinition(k))
						addFinding("non-literal-load", "require(<expression>)", t);
				} else if (
					isPunct(next, ".") &&
					isWord(at(k + 2), "resolve") &&
					literalCall(k + 3) !== undefined
				) {
					addRef("require-resolve", literalCall(k + 3) as string, t, false);
				} else {
					addFinding("non-literal-load", "require used as a value", t);
				}
				break;
			}
			case "createRequire":
			case "getBuiltinModule":
				addFinding("non-literal-load", t.value, t);
				break;
			case "_load":
			case "_resolveFilename":
			case "_compile":
				// CommonJS loader internals (module.constructor._load and the like).
				if (isProperty(k)) addFinding("non-literal-load", `.${t.value}`, t);
				break;
			case "eval":
			case "Function":
				if (isProperty(k) && !isWord(at(k - 2), ...GLOBAL_OBJECTS)) break;
				// A key with a literal value is data (`{ eval: 2 }`); `{ eval: run } = x` is not.
				if (isKey(k) && !isDestructuredAlias(k)) break;
				if (isMemberDefinition(k)) break;
				addFinding("code-loading", t.value, t);
				break;
			case "constructor": {
				if (isProperty(k)) {
					const read =
						(isPunct(next, ".") && isWord(at(k + 2), "name")) ||
						isPunct(next, ...COMPARISON) ||
						(isPunct(at(k - 3), ...COMPARISON) &&
							!isPunct(next, "(", ".", "?.", "[", "="));
					if (!read) addFinding("code-loading", ".constructor", t);
				} else if (
					isDestructuredAlias(k) ||
					(isShorthand(k) && destructured(k) !== undefined)
				)
					addFinding("code-loading", "constructor taken out of an object", t);
				break;
			}
			case "dlopen":
				if (isProperty(k)) addFinding("code-loading", ".dlopen", t);
				else if (
					!(isKey(k) && !isDestructuredAlias(k)) &&
					!isMemberDefinition(k)
				)
					addFinding("code-loading", "dlopen", t);
				break;
			case "binding":
			case "_linkedBinding":
				if (isProperty(k) && isWord(at(k - 2), "process"))
					addFinding("code-loading", `process.${t.value}`, t);
				else if (
					(isAliasKey(k) || isShorthand(k)) &&
					destructured(k) === "process"
				)
					addFinding("code-loading", `process.${t.value}`, t);
				break;
		}
	}
}

const REFERENCE =
	/^[ \t]*\/\/\/[ \t]*<reference\s+(path|types)\s*=\s*(["'])(.*?)\2/gm;

export interface ScanOptions {
	readonly jsx?: boolean;
	/**
	 * JSX files: "refuse" (the default) throws at the first code-shaped text the lexer read as
	 * text; "report" returns them as `suspects` for the caller to settle (see readers.ts).
	 */
	readonly crossCheck?: "refuse" | "report";
}

/** Scan one source file. Throws ScanError when it cannot be read reliably. */
export function scanSource(
	source: string,
	options: ScanOptions = {},
): SourceScan {
	const lineOf = lineIndex(source);
	const readings: Array<readonly Token[]> = [];
	let firstError: LexError | undefined;
	const queue: Array<Map<number, "regex" | "division">> = [new Map()];
	const tried = new Set<string>();
	let firstAmbiguous: number | undefined;
	while (queue.length > 0) {
		const decisions = queue.shift() as Map<number, "regex" | "division">;
		const key = [...decisions].sort((a, b) => a[0] - b[0]).join(";");
		if (tried.has(key)) continue;
		tried.add(key);
		if (tried.size > MAX_READINGS)
			throw new ScanError(
				firstAmbiguous === undefined ? 1 : lineOf(firstAmbiguous),
				`more than ${MAX_READINGS} readings of its ambiguous slashes (the first is on this line); put the operands of a division in parentheses or end the statement before it with a semicolon`,
			);
		let ambiguous: readonly Ambiguity[];
		try {
			const lexed = tokenize(source, { jsx: options.jsx === true, decisions });
			readings.push(lexed.tokens);
			ambiguous = lexed.ambiguous;
		} catch (error) {
			if (!(error instanceof LexError)) throw error;
			firstError ??= error;
			ambiguous = error.ambiguous;
		}
		for (const a of ambiguous) {
			firstAmbiguous ??= a.offset;
			if (decisions.has(a.offset)) continue;
			const other = new Map(decisions);
			other.set(a.offset, a.chose === "regex" ? "division" : "regex");
			queue.push(other);
		}
	}
	if (readings.length === 0) {
		const error = firstError as LexError;
		throw new ScanError(lineOf(error.offset), error.message);
	}
	const sink = {
		refs: new Map<string, ModuleRef>(),
		findings: new Map<string, Finding>(),
		strings: new Map<number, StringLiteral>(),
	};
	for (const tokens of readings) extract(tokens, lineOf, sink);
	for (const match of source.matchAll(REFERENCE)) {
		const types = match[1] === "types";
		sink.refs.set(`${match.index}\0${match[3]}`, {
			form: types ? "reference-types" : "reference-path",
			specifier: match[3] as string,
			offset: match.index,
			line: lineOf(match.index),
			typeOnly: true,
		});
	}
	let suspects: Array<Suspect & { readonly line: number }> | undefined;
	if (options.jsx === true) {
		const codeWords = new Map<number, string>();
		for (const tokens of readings)
			for (const t of tokens)
				if (t.kind === "word") codeWords.set(t.start, t.value);
		suspects = crossCheck(source, codeWords).map((x) => ({
			...x,
			line: lineOf(x.offset),
		}));
		const first = suspects[0];
		if (options.crossCheck !== "report" && first !== undefined)
			throw new ScanError(
				first.line,
				`a plain-text scan reads "${first.text}" as code but the lexer read it as text; rewrite it so the checker can read it`,
			);
	}
	const byOffset = <T extends { readonly line: number }>(
		entries: Iterable<[string | number, T]>,
	) =>
		[...entries]
			.sort((a, b) => {
				const ka = typeof a[0] === "number" ? a[0] : Number.parseInt(a[0], 10);
				const kb = typeof b[0] === "number" ? b[0] : Number.parseInt(b[0], 10);
				return ka - kb;
			})
			.map(([, v]) => v);
	return {
		refs: byOffset(sink.refs),
		findings: byOffset(sink.findings),
		strings: byOffset(sink.strings),
		...(suspects !== undefined ? { suspects } : {}),
	};
}

/** Module specifiers a file names, in source order (kept for the security tests' graph helper). */
export function extractModuleSpecifiers(source: string): string[] {
	return scanSource(source).refs.map((ref) => ref.specifier);
}
