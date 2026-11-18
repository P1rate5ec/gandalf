/**
 * The esbuild reader itself: one build reads every file's imports, a second prints each file
 * for the code-loading word scan (split out of esbuild_reader.ts, sweep SB-3; no change of
 * behaviour). esbuild_reader.ts explains the reader and loads the esbuild it runs with.
 */
import { dirname, extname, resolve } from "node:path";
import { blankSpans, errorsOf, withoutHashbang } from "./esbuild_text.js";
import type {
	Esbuild,
	EsbuildFinding,
	EsbuildKind,
	EsbuildRead,
	EsbuildRef,
	Location,
	Message,
} from "./esbuild_types.js";
import { type Printed, printedFindings, sourceLines } from "./loading_words.js";
import type { Finding } from "./scan.js";

/**
 * How a file is printed for the word scan. From esbuild's typings (lib/main.d.ts, CommonOptions)
 * and its documented behaviour, checked by tests (import_boundaries_fix2.test.ts, WORDS):
 * - `legalComments: "none"` drops legal comments (`/*!`, `@license`, `@preserve`), the only
 *   comments esbuild keeps by option;
 * - `minifyWhitespace: true` drops every other comment esbuild would otherwise reprint (comments
 *   inside call arguments such as `import(/* @vite-ignore *\/ "x")`, `/* @__PURE__ *\/` and the
 *   ones it writes itself after an inlined enum value); it removes whitespace only, so no name is
 *   renamed and no code is dropped (`minifyIdentifiers` and `minifySyntax` stay off, and
 *   `treeShaking: false` keeps unused code);
 * - `target: "esnext"` lowers nothing, so esbuild adds no helper code of its own (decorators are
 *   the exception: their helpers are scanned too, fail closed);
 * - `charset: "utf8"` prints names and strings unescaped (`\u0065val` is printed `eval`);
 * - types are erased by the TypeScript loader; `verbatimModuleSyntax` keeps every value import.
 * A source map (`sourcemap: "external"`, kept in memory) maps each match back to its source line.
 */
const PRINT_OPTIONS: Readonly<Record<string, unknown>> = {
	target: "esnext",
	legalComments: "none",
	minifyWhitespace: true,
	minifyIdentifiers: false,
	minifySyntax: false,
	treeShaking: false,
	keepNames: false,
	charset: "utf8",
	sourcemap: "external",
	sourcesContent: false,
	logLevel: "silent",
	logLimit: 0,
	tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true } },
};

const LOADERS: Readonly<Record<string, string>> = {
	".ts": "ts",
	".mts": "ts",
	".cts": "ts",
	".tsx": "tsx",
	".js": "js",
	".mjs": "js",
	".cjs": "js",
	".jsx": "jsx",
};
const KINDS = new Set<string>([
	"import-statement",
	"require-call",
	"dynamic-import",
	"require-resolve",
]);
const FINDINGS: Readonly<Record<string, EsbuildFinding["kind"]>> = {
	"unsupported-dynamic-import": "non-literal-load",
	"unsupported-require-call": "non-literal-load",
	"indirect-require": "non-literal-load",
	"direct-eval": "code-loading",
};
const CONSTRUCTS: Readonly<Record<string, string>> = {
	"unsupported-dynamic-import": "import(<expression>)",
	"unsupported-require-call": "require(<expression>)",
	"indirect-require": "require used as a value",
	"direct-eval": "eval",
};
/** A glob import esbuild builds from `import(\`./x/${y}\`)` or `require("./x/" + y)`. */
const GLOB_ERROR = /^Could not resolve (?:import|require)\(".*\*.*"\)$/;
/** Files per esbuild build. */
const BATCH = 1000;
/** Files whose CommonJS reading may add a `require.resolve` (esbuild records it only there). */
const MAY_RESOLVE = /resolve|\\u/;

export class EsbuildReader {
	constructor(private readonly esbuild: Esbuild) {}

	get version(): string {
		return this.esbuild.version;
	}

	/** Read every file (absolute real paths; `texts` holds what the check decoded). */
	readAll(
		files: readonly string[],
		texts: ReadonlyMap<string, string>,
	): Map<string, EsbuildRead> {
		const out = new Map<string, EsbuildRead>();
		const batchable = files.filter(
			(f) => LOADERS[extname(f)] !== undefined && !f.includes("\0"),
		);
		const batched = new Set(batchable);
		const single = files.filter((f) => !batched.has(f));
		const failed: string[] = [];
		// Batches of a bounded size keep esbuild's memory flat on a very large tree.
		for (let k = 0; k < batchable.length; k += BATCH)
			failed.push(...this.batch(batchable.slice(k, k + BATCH), out));
		for (const f of [...single, ...failed])
			out.set(f, this.one(f, texts.get(f) ?? ""));
		const read = [...out.entries()].filter(([, r]) => r.ok).map(([f]) => f);
		for (let k = 0; k < read.length; k += BATCH)
			this.print(read.slice(k, k + BATCH), texts, out);
		for (const f of files) {
			const text = texts.get(f) ?? "";
			const read = out.get(f);
			if (read?.ok === true && MAY_RESOLVE.test(text)) {
				const extra = this.commonJsResolves(f, text);
				if (extra.length > 0)
					out.set(f, { ...read, refs: [...read.refs, ...extra] });
			}
		}
		// The words are looked for last, so `require.resolve("x")` esbuild recorded is known.
		for (const [f, read] of out)
			if (read.ok)
				out.set(f, {
					...read,
					words: printedFindings(read.printed, read.refs),
				});
		return out;
	}

	/** Print files (already parsed) for the word scan; a file that cannot be printed is refused. */
	private print(
		files: readonly string[],
		texts: ReadonlyMap<string, string>,
		out: Map<string, EsbuildRead>,
	): void {
		const printed = new Map<string, Printed>();
		const batchable = files.filter((f) => LOADERS[extname(f)] !== undefined);
		try {
			if (batchable.length > 0) {
				const dir = "/import-boundaries-output-is-never-written";
				const result = this.esbuild.buildSync({
					...PRINT_OPTIONS,
					bundle: false,
					write: false,
					absWorkingDir: "/",
					outdir: dir,
					entryPoints: batchable.map((f, i) => ({ in: f, out: `e${i}` })),
				});
				const text = new Map(
					(result.outputFiles ?? []).map((o) => [o.path, o.text]),
				);
				batchable.forEach((f, i) => {
					const code = text.get(`${dir}/e${i}.js`);
					if (code !== undefined)
						printed.set(f, {
							code: withoutHashbang(code),
							lineAt: sourceLines(code, text.get(`${dir}/e${i}.js.map`)),
						});
				});
			}
		} catch {
			// Printed one by one below.
		}
		for (const f of files) {
			const read = out.get(f);
			if (read?.ok !== true) continue;
			const p = printed.get(f) ?? this.printOne(f, texts.get(f) ?? "");
			if (typeof p === "string") out.set(f, { ok: false, line: 0, message: p });
			else out.set(f, { ...read, printed: p });
		}
	}

	/** One file through esbuild's transform; a string is why it cannot be printed. */
	private printOne(file: string, text: string): Printed | string {
		const loader = LOADERS[extname(file).toLowerCase()];
		if (loader === undefined)
			return `esbuild cannot print it: no loader for ${extname(file)}`;
		try {
			const result = this.esbuild.transformSync(text, {
				...PRINT_OPTIONS,
				loader,
				sourcefile: file,
			});
			return {
				code: withoutHashbang(result.code),
				lineAt: sourceLines(result.code, result.map),
			};
		} catch (error) {
			const first = errorsOf(error)[0];
			return `esbuild cannot print it: ${first?.text ?? (error instanceof Error ? error.message.split("\n")[0] : String(error))}`;
		}
	}

	stop(): Promise<void> {
		return this.esbuild.stop();
	}

	private options(format: "esm" | "cjs"): Record<string, unknown> {
		return {
			bundle: true,
			write: false,
			metafile: true,
			external: ["*"],
			platform: "node",
			format,
			logLevel: "silent",
			logLimit: 0,
			absWorkingDir: "/",
			outdir: "/import-boundaries-output-is-never-written",
			// Keep every value import (only `import type` and `export type` are erased).
			tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true } },
			logOverride: Object.fromEntries(
				Object.keys(FINDINGS).map((id) => [id, "warning"]),
			),
		};
	}

	/** One build over many files; returns the files that must be read one by one. */
	private batch(
		files: readonly string[],
		out: Map<string, EsbuildRead>,
	): string[] {
		if (files.length === 0) return [];
		const wanted = new Set(files);
		try {
			const result = this.esbuild.buildSync({
				...this.options("esm"),
				entryPoints: files.map((f, i) => ({ in: f, out: `e${i}` })),
			});
			const byFile = new Map<string, EsbuildRead & { ok: true }>();
			for (const [key, input] of Object.entries(
				result.metafile?.inputs ?? {},
			)) {
				const file = resolve("/", key);
				if (!wanted.has(file)) continue;
				byFile.set(file, {
					ok: true,
					refs: refsOf(input.imports),
					findings: [],
					...UNPRINTED,
				});
			}
			for (const w of result.warnings) {
				const finding = findingOf(w);
				const file = w.location ? resolve("/", w.location.file) : "";
				const read = byFile.get(file);
				if (finding !== undefined && read !== undefined)
					byFile.set(file, { ...read, findings: [...read.findings, finding] });
				else if (finding !== undefined) return files.slice();
			}
			const missing: string[] = [];
			for (const f of files) {
				const read = byFile.get(f);
				if (read === undefined) missing.push(f);
				else out.set(f, read);
			}
			return missing;
		} catch (error) {
			const errors = errorsOf(error);
			const bad = new Set(
				errors.map((e) => (e.location ? resolve("/", e.location.file) : "")),
			);
			// Errors that name their files: read the rest together once more, those one by one.
			if (errors.length === 0 || [...bad].some((f) => !wanted.has(f)))
				return files.slice();
			const rest = files.filter((f) => !bad.has(f));
			if (rest.length === files.length) return files.slice();
			return [...bad, ...this.batch(rest, out)];
		}
	}

	/** One file through stdin; a glob import's argument is blanked and the file read again. */
	private one(file: string, text: string): EsbuildRead {
		const loader = LOADERS[extname(file).toLowerCase()];
		if (loader === undefined)
			return {
				ok: false,
				line: 0,
				message: `esbuild has no loader for ${extname(file)}`,
			};
		let contents = text;
		for (let attempt = 0; attempt < 4; attempt++) {
			try {
				const result = this.esbuild.buildSync({
					...this.options("esm"),
					stdin: {
						contents,
						loader,
						sourcefile: file,
						resolveDir: dirname(file),
					},
				});
				const inputs = Object.values(result.metafile?.inputs ?? {});
				return {
					ok: true,
					refs: inputs.flatMap((i) => refsOf(i.imports)),
					findings: result.warnings.flatMap((w) => findingOf(w) ?? []),
					...UNPRINTED,
				};
			} catch (error) {
				const errors = errorsOf(error);
				const first = errors[0];
				if (first === undefined)
					return { ok: false, line: 0, message: String(error) };
				if (!errors.every((e) => GLOB_ERROR.test(e.text) && e.location)) {
					return {
						ok: false,
						line: first.location?.line ?? 0,
						message: first.text,
					};
				}
				const blanked = blankSpans(
					contents,
					errors.map((e) => e.location as Location),
				);
				if (blanked === undefined)
					return {
						ok: false,
						line: first.location?.line ?? 0,
						message: `${first.text} (and the checker could not locate it to read the rest)`,
					};
				contents = blanked;
			}
		}
		return { ok: false, line: 0, message: "too many glob imports to read" };
	}

	/** `require.resolve("x")` is recorded only when esbuild writes CommonJS. */
	private commonJsResolves(file: string, text: string): EsbuildRef[] {
		const loader = LOADERS[extname(file).toLowerCase()];
		if (loader === undefined) return [];
		try {
			const result = this.esbuild.buildSync({
				...this.options("cjs"),
				stdin: {
					contents: text,
					loader,
					sourcefile: file,
					resolveDir: dirname(file),
				},
			});
			return Object.values(result.metafile?.inputs ?? {})
				.flatMap((i) => refsOf(i.imports))
				.filter((r) => r.kind === "require-resolve");
		} catch {
			// A file CommonJS cannot express (top-level await) has no require.resolve to add.
			return [];
		}
	}
}

/** Until a file is printed (print() replaces it, or refuses the file). */
const UNPRINTED = {
	words: [] as readonly Finding[],
	printed: { code: "", lineAt: () => 0 } as Printed,
};

function refsOf(
	imports: ReadonlyArray<{ readonly path: string; readonly kind: string }>,
): EsbuildRef[] {
	return imports
		.filter((i) => KINDS.has(i.kind) && i.path !== "<runtime>")
		.map((i) => ({ kind: i.kind as EsbuildKind, specifier: i.path }));
}

function findingOf(w: Message): EsbuildFinding | undefined {
	const kind = FINDINGS[w.id];
	if (kind === undefined) return undefined;
	return {
		kind,
		construct: CONSTRUCTS[w.id] as string,
		line: w.location?.line ?? 0,
	};
}
