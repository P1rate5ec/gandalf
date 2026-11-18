/**
 * The esbuild reader's result types, and the few esbuild types it uses (split out of
 * esbuild_reader.ts, sweep SB-3; no change of behaviour). See esbuild_reader.ts.
 */
import type { Printed } from "./loading_words.js";
import type { Finding } from "./scan.js";

export type EsbuildKind =
	| "import-statement"
	| "require-call"
	| "dynamic-import"
	| "require-resolve";

export interface EsbuildRef {
	readonly kind: EsbuildKind;
	readonly specifier: string;
}
export interface EsbuildFinding {
	readonly kind: "non-literal-load" | "code-loading";
	readonly construct: string;
	readonly line: number;
}
export type EsbuildRead =
	| {
			readonly ok: true;
			readonly refs: readonly EsbuildRef[];
			/** esbuild's own warnings (non-literal loads, indirect require, direct eval). */
			readonly findings: readonly EsbuildFinding[];
			/** The code-loading words in esbuild's printed output (loading_words.ts). */
			readonly words: readonly Finding[];
			/** That printed output, for the plain-text scan of a file the lexer cannot read. */
			readonly printed: Printed;
	  }
	| { readonly ok: false; readonly line: number; readonly message: string };

// The few esbuild types the reader uses (esbuild is not a declared dependency, so its own
// typings are not importable from here).
export interface Location {
	readonly file: string;
	readonly line: number;
	readonly column: number;
	readonly length: number;
	readonly lineText: string;
}
export interface Message {
	readonly id: string;
	readonly text: string;
	readonly location: Location | null;
}
export interface Metafile {
	readonly inputs: Record<
		string,
		{
			readonly imports: ReadonlyArray<{
				readonly path: string;
				readonly kind: string;
				readonly external?: boolean;
			}>;
		}
	>;
}
export interface Esbuild {
	readonly version: string;
	buildSync(options: Record<string, unknown>): {
		readonly metafile?: Metafile;
		readonly warnings: readonly Message[];
		readonly outputFiles?: ReadonlyArray<{
			readonly path: string;
			readonly text: string;
		}>;
	};
	transformSync(
		input: string,
		options: Record<string, unknown>,
	): { readonly code: string; readonly map: string };
	stop(): Promise<void>;
}
