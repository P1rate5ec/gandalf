/**
 * The scan's result types and its error (split out of scan.ts, sweep SB-3; no change of
 * behaviour). See scan.ts.
 */
import type { Suspect } from "./crosscheck.js";
import type { LoadingWordName } from "./loading_words.js";

/** The words the scan acts on: the shared table's, and the two of import statements. */
export type ScanWord = LoadingWordName | "export" | "from";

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
