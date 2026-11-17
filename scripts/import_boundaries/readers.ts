/**
 * The two readers of a source file, joined (D-030; the ruling on the reader, review BR-1, BR-6,
 * BR-8). esbuild (the parser tsx runs the code with) and the lexer read every file
 * independently; the rules are applied to the union of what they find, so a missed import needs
 * both to be wrong at the same place. Where they disagree nothing extra is reported.
 *
 * - A file esbuild cannot parse is refused (fail closed): it would not run either.
 * - A file only the lexer cannot read is not refused for that alone. Its type-only imports,
 *   which esbuild erases, are then found by a plain pattern over the source text, and its
 *   code-loading constructs by the plain-text scan of crosscheck.ts over esbuild's printed
 *   output (no comments, review BR2-5).
 * - In a JSX file, code-shaped text the lexer read as text is settled by esbuild when it is an
 *   import, and is a finding when it is a code-loading construct.
 * - Constructs that load code without an import (eval, .constructor, createRequire and the
 *   rest) come from two readers as well (the second ruling, review BR2-1, BR2-2): the lexer's
 *   token scan, and the plain word scan of esbuild's printed output (loading_words.ts). esbuild
 *   adds its own warnings: non-literal loads and direct eval.
 */
import { crossCheck } from "./crosscheck.js";
import type { EsbuildRead, EsbuildRef } from "./esbuild_reader.js";
import {
	type Finding,
	lineIndex,
	type ModuleRef,
	type RefForm,
	ScanError,
	type SourceScan,
	type StringLiteral,
	scanSource,
} from "./scan.js";

export interface ReadOptions {
	readonly jsx: boolean;
	/** Whether the lexer reads (false only in tests of esbuild alone). */
	readonly lexer: boolean;
	/** What esbuild read, or undefined when it is not reading (tests of the lexer alone). */
	readonly esbuild: EsbuildRead | undefined;
}

const FORM: Readonly<Record<EsbuildRef["kind"], RefForm>> = {
	"import-statement": "import",
	"require-call": "require",
	"dynamic-import": "dynamic-import",
	"require-resolve": "require-resolve",
};

/** Type-only forms esbuild erases, for a file the lexer cannot read. */
const TYPE_ONLY: readonly RegExp[] = [
	/\b(?:import|export)\s+type\b[^;]{0,4000}?\bfrom\s*(["'])([^"'\r\n]+)\1/g,
	/\bimport\s+type\s+[\w$]+\s*=\s*require\s*\(\s*(["'])([^"'\r\n]+)\1/g,
	/\btypeof\s+import\s*\(\s*(["'])([^"'\r\n]+)\1/g,
	/^[ \t]*\/\/\/[ \t]*<reference\s+(?:path|types)\s*=\s*(["'])(.*?)\1/gm,
];
const QUOTED_EVALS =
	/(["'`])((?:(?!\1)[^\\\r\n]|\\.){0,400}?evals(?:(?!\1)[^\\\r\n]|\\.){0,400}?)\1/g;

/** Read one source file with both readers. Throws ScanError when it must be refused. */
export function readSource(text: string, options: ReadOptions): SourceScan {
	const lineOf = lineIndex(text);
	const esbuild = options.esbuild;
	if (esbuild !== undefined && !esbuild.ok)
		throw new ScanError(
			esbuild.line,
			`esbuild, the parser tsx runs this code with, cannot parse it: ${esbuild.message}`,
		);
	let lexed: SourceScan | undefined;
	let lexError: ScanError | undefined;
	if (options.lexer) {
		try {
			lexed = scanSource(text, {
				jsx: options.jsx,
				crossCheck: esbuild === undefined ? "refuse" : "report",
			});
		} catch (error) {
			if (!(error instanceof ScanError)) throw error;
			lexError = error;
		}
	}
	if (esbuild === undefined) {
		if (lexError !== undefined) throw lexError;
		return lexed as SourceScan;
	}

	const refs: ModuleRef[] = [...(lexed?.refs ?? [])];
	const findings: Finding[] = [...(lexed?.findings ?? [])];
	let strings: readonly StringLiteral[] = lexed?.strings ?? [];
	if (options.lexer && lexed === undefined) {
		refs.push(...typeOnlyRefs(text, lineOf));
		strings = quotedStrings(text, lineOf);
		const printed = esbuild.printed;
		for (const s of crossCheck(printed.code, undefined))
			if (s.kind !== "import")
				findings.push({
					kind: s.kind,
					construct: s.construct,
					line: printed.lineAt(s.offset),
				});
	}
	for (const s of lexed?.suspects ?? [])
		if (s.kind !== "import")
			findings.push({ kind: s.kind, construct: s.construct, line: s.line });

	// The union: esbuild's references the lexer did not find as value references.
	const seen = new Set(refs.filter((r) => !r.typeOnly).map((r) => r.specifier));
	for (const r of esbuild.refs) {
		if (seen.has(r.specifier)) continue;
		seen.add(r.specifier);
		const offset = locate(text, r.specifier);
		refs.push({
			form: FORM[r.kind],
			specifier: r.specifier,
			offset: offset ?? text.length,
			line: offset === undefined ? 0 : lineOf(offset),
			typeOnly: false,
		});
	}
	const findingKeys = new Set(findings.map((f) => `${f.kind}\0${f.line}`));
	for (const f of esbuild.findings) {
		const key = `${f.kind}\0${f.line}`;
		if (findingKeys.has(key)) continue;
		findingKeys.add(key);
		findings.push(f);
	}
	// The word scan: each word once per line, where the other readers found nothing there.
	const words = new Set<string>();
	for (const f of esbuild.words) {
		const key = `${f.kind}\0${f.line}`;
		const word = `${key}\0${f.construct}`;
		if (findingKeys.has(key) || words.has(word)) continue;
		words.add(word);
		findings.push(f);
	}
	return {
		refs: refs.sort((a, b) => a.offset - b.offset),
		findings: findings.sort((a, b) => a.line - b.line),
		strings,
		lexerRead: lexed !== undefined,
		...(lexError === undefined
			? {}
			: { lexerProblem: `line ${lexError.line}: ${lexError.message}` }),
		printedWords: [...new Set(esbuild.words.map((f) => f.construct))],
	};
}

/** Where a specifier is written as a literal, for the line of a finding (best effort). */
function locate(text: string, specifier: string): number | undefined {
	for (const q of ['"', "'", "`"]) {
		const at = text.indexOf(`${q}${specifier}${q}`);
		if (at >= 0) return at;
	}
	return undefined;
}

function typeOnlyRefs(
	text: string,
	lineOf: (offset: number) => number,
): ModuleRef[] {
	const out: ModuleRef[] = [];
	for (const pattern of TYPE_ONLY)
		for (const m of text.matchAll(pattern)) {
			const reference = m[0].trimStart().startsWith("///");
			out.push({
				form: reference
					? /types\s*=/.test(m[0])
						? "reference-types"
						: "reference-path"
					: "import",
				specifier: m[2] as string,
				offset: m.index,
				line: lineOf(m.index),
				typeOnly: true,
			});
		}
	return out;
}

function quotedStrings(
	text: string,
	lineOf: (offset: number) => number,
): StringLiteral[] {
	return [...text.matchAll(QUOTED_EVALS)].map((m) => ({
		value: m[2] as string,
		line: lineOf(m.index),
		template: m[1] === "`",
	}));
}
