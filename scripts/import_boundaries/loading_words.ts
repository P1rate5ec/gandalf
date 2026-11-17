/**
 * The names that load or run code without an import (D-030; review BR2-1, BR2-2, the second
 * ruling on the reader). One table serves both readers, so they cannot drift: the lexer's token
 * scan (scan.ts) switches over these words and TypeScript refuses a case that is not in the
 * table; the esbuild-output scan below looks for the same words.
 *
 * The esbuild-output scan: esbuild prints each file with its types erased and every comment
 * removed (see PRINT_OPTIONS in esbuild_reader.ts), and the printed text is searched by plain
 * patterns that need no lexing. In a file of the public closure, a match is a
 * `public-no-code-loading` finding whether it sits in code, a string or a regular expression:
 * this fails closed on purpose, because a string or pattern that holds the word can be turned
 * into the construct, and telling the two apart is the lexing this scan exists to avoid.
 */
import type { EsbuildRef } from "./esbuild_reader.js";
import type { Finding } from "./scan.js";

export interface LoadingWord {
	/** What the lexer's scan reports for the word when it is used as code. */
	readonly lexer: "code-loading" | "non-literal-load" | "reference";
	/** How the word is matched in esbuild's printed output. */
	readonly printed: string;
}

export const LOADING_WORDS = {
	eval: { lexer: "code-loading", printed: "the whole word, anywhere" },
	Function: { lexer: "code-loading", printed: "the whole word, anywhere" },
	constructor: {
		lexer: "code-loading",
		printed:
			"the whole word, anywhere but a class's own constructor declaration (`{constructor(`, `;constructor(` or `}constructor(`) and the exact read `.constructor.name` (ruled 2026-11-16: it reads a string)",
	},
	createRequire: {
		lexer: "non-literal-load",
		printed: "the whole word, anywhere",
	},
	getBuiltinModule: {
		lexer: "non-literal-load",
		printed: "the whole word, anywhere",
	},
	dlopen: { lexer: "code-loading", printed: "the whole word, anywhere" },
	binding: {
		lexer: "code-loading",
		printed:
			"the whole word as a property name (after `.` or `?.`, a key in an object literal or pattern, a string that is exactly the word), and anywhere in a file whose output names `process`",
	},
	_linkedBinding: {
		lexer: "code-loading",
		printed: "the whole word, anywhere",
	},
	_load: { lexer: "non-literal-load", printed: "the whole word, anywhere" },
	_resolveFilename: {
		lexer: "non-literal-load",
		printed: "the whole word, anywhere",
	},
	_compile: { lexer: "non-literal-load", printed: "the whole word, anywhere" },
	require: {
		lexer: "reference",
		printed:
			'the whole word, anywhere but `require("x")` and `require.resolve("x")` calls that esbuild itself recorded for this file',
	},
	import: {
		lexer: "reference",
		printed:
			"`import.meta` in any form but reading its `url`, `dirname` or `filename`",
	},
} as const satisfies Record<string, LoadingWord>;

export type LoadingWordName = keyof typeof LOADING_WORDS;

/** The words a computed member with a literal name (`x["eval"]`) is refused for (lexer). */
export const COMPUTED_WORDS: ReadonlyMap<string, Finding["kind"]> = new Map(
	Object.entries(LOADING_WORDS).flatMap(([word, w]) =>
		w.lexer === "reference" && word !== "require"
			? []
			: [
					[
						word,
						w.lexer === "code-loading"
							? ("code-loading" as const)
							: ("non-literal-load" as const),
					],
				],
	),
);

const ID = String.raw`[\p{ID_Continue}$]`;
/** Not part of a longer name; an escape such as `\n` right before the word also starts it. */
const START = String.raw`(?:(?<!${ID})|(?<=\\[0bfnrtv]))`;
const WORDS = Object.keys(LOADING_WORDS).filter((w) => w !== "import");
const WORD = new RegExp(`${START}(${WORDS.join("|")})(?!${ID})`, "gu");
const IMPORT_META = new RegExp(`${START}import\\.meta(?!${ID})`, "gu");
const META_READ = new RegExp(`^\\.(?:url|dirname|filename)(?!${ID})`, "u");
const PROCESS = new RegExp(`${START}process(?!${ID})`, "u");
/** A class constructor declaration as esbuild prints it with whitespace removed. */
const DECLARATION = /[{};]$/;
/** `.name` as a whole word right after `.constructor` (the ruled exemption: a string read). */
const NAME_READ = new RegExp(`^\\.name(?!${ID})`, "u");
/**
 * `binding` as a property name in esbuild's printed output (review BR3-2): after `.` (so also
 * `?.`), a key in an object literal or pattern (`{binding:`, `,binding}`, `{binding=`,
 * `{binding(`), or a string that is exactly the word (`["binding"]`, `Reflect.get(p,"binding")`).
 */
const PROPERTY_BEFORE = /[.]$/;
const KEY_BEFORE = /[{,]$/;
const KEY_AFTER = /^[:,}=(]/;
/** `("x")` or `.resolve("x")` right after `require`, with one double-quoted literal. */
const REQUIRE_CALL = /^(\.resolve)?\("((?:[^"\\\n]|\\.)*)"\)/;

export interface Printed {
	/** esbuild's output of the file, comments removed. */
	readonly code: string;
	/** The 1-based source line of an offset in `code` (0 when the source map has none). */
	readonly lineAt: (offset: number) => number;
}

/** The code-loading words in a file's printed output (see the header). */
export function printedFindings(
	printed: Printed,
	refs: readonly EsbuildRef[],
): Finding[] {
	const code = printed.code;
	const out: Finding[] = [];
	const add = (construct: string, offset: number) => {
		const near = code
			.slice(Math.max(0, offset - 30), offset + construct.length + 30)
			.replace(/\s+/g, " ");
		out.push({
			kind: "code-loading",
			construct,
			line: printed.lineAt(offset),
			printed: true,
			note: `"${construct}" is in this file as esbuild prints it (near ${JSON.stringify(near)}), and code that names it can run code the import graph cannot see; a string or regular expression that contains the word is refused too (fail closed), so it must be moved out of the public closure or rewritten`,
		});
	};
	const recorded = (kind: EsbuildRef["kind"], specifier: string) =>
		refs.some((r) => r.kind === kind && r.specifier === specifier);
	const namesProcess = PROCESS.test(code);
	for (const m of code.matchAll(WORD)) {
		const word = m[1] as string;
		const at = m.index;
		const after = code.slice(at + word.length);
		if (word === "constructor") {
			if (after.startsWith("(") && DECLARATION.test(code.slice(0, at)))
				continue;
			// `x.constructor.name` reads a string; any other constructor in it is its own match.
			if (code[at - 1] === "." && NAME_READ.test(after)) continue;
		} else if (word === "binding") {
			const before = code.slice(Math.max(0, at - 1), at);
			const quoted = /^["'`]$/.test(before) && after.startsWith(before);
			const property =
				PROPERTY_BEFORE.test(before) ||
				(KEY_BEFORE.test(before) && KEY_AFTER.test(after)) ||
				quoted;
			if (!namesProcess && !property) continue;
		} else if (word === "require") {
			const call = REQUIRE_CALL.exec(after);
			const property = /\??\.$/.test(code.slice(Math.max(0, at - 2), at));
			if (call !== null && !property) {
				let specifier: string | undefined;
				try {
					specifier = JSON.parse(`"${call[2]}"`) as string;
				} catch {
					specifier = undefined;
				}
				if (
					specifier !== undefined &&
					recorded(call[1] ? "require-resolve" : "require-call", specifier)
				)
					continue;
			}
		}
		add(word, at);
	}
	for (const m of code.matchAll(IMPORT_META)) {
		if (META_READ.test(code.slice(m.index + "import.meta".length))) continue;
		add("import.meta", m.index);
	}
	return out.sort((a, b) => a.line - b.line);
}

// --- source maps --------------------------------------------------------------------------

const BASE64 =
	"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const DIGIT = new Map([...BASE64].map((c, i) => [c, i]));

/**
 * `lineAt` for a printed file from its version 3 source map (as esbuild writes it): each output
 * offset maps to the source line of the last mapping at or before it.
 */
export function sourceLines(
	code: string,
	mapJson: string | undefined,
): (offset: number) => number {
	let mappings = "";
	try {
		const map = JSON.parse(mapJson ?? "{}") as { mappings?: unknown };
		if (typeof map.mappings === "string") mappings = map.mappings;
	} catch {
		mappings = "";
	}
	// Per output line: [output column, source line] pairs in column order.
	const lines: Array<Array<[number, number]>> = [];
	let srcLine = 0;
	for (const group of mappings.split(";")) {
		const segments: Array<[number, number]> = [];
		let col = 0;
		for (const segment of group.split(",")) {
			if (segment === "") continue;
			const values: number[] = [];
			let value = 0;
			let shift = 0;
			for (const c of segment) {
				const digit = DIGIT.get(c);
				if (digit === undefined) break;
				value += (digit & 31) << shift;
				if (digit & 32) shift += 5;
				else {
					values.push(value & 1 ? -(value >>> 1) : value >>> 1);
					value = 0;
					shift = 0;
				}
			}
			col += values[0] ?? 0;
			if (values.length >= 4) {
				srcLine += values[2] as number;
				segments.push([col, srcLine]);
			}
		}
		lines.push(segments);
	}
	const starts = [0];
	for (let i = 0; i < code.length; i++)
		if (code[i] === "\n") starts.push(i + 1);
	return (offset) => {
		let line = starts.length - 1;
		while (line > 0 && (starts[line] as number) > offset) line--;
		const col = offset - (starts[line] as number);
		for (let l = line; l >= 0; l--) {
			const segments = lines[l] ?? [];
			for (let s = segments.length - 1; s >= 0; s--) {
				const [c, src] = segments[s] as [number, number];
				if (l < line || c <= col) return src + 1;
			}
		}
		return 0;
	};
}
