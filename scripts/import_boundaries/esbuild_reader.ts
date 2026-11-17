/**
 * The first reader of a file's imports (D-030; review BR-1, the ruling on the reader): the
 * esbuild that `tsx` runs this project's code with. The imports of a file are read by the parser
 * that runs it, so a construct a hand-written reader misreads (a `/` taken for division) cannot
 * hide an import from the check.
 *
 * Which esbuild: the one `tsx` itself depends on, loaded from the real folder of the installed
 * `tsx` package, so it follows `tsx` on an upgrade. It is not declared in package.json: declaring
 * it makes pnpm re-resolve vite's peers (esbuild is one of them), which this offline install
 * cannot do. Fail closed: if `tsx` or its esbuild cannot be found or loaded, lies outside the
 * project's node_modules, or is not the esbuild pnpm-lock.yaml pins for the installed `tsx`, the
 * check stops with one `reader-unavailable` violation; it never falls back to the lexer alone.
 *
 * How: one `buildSync` over many files with `bundle`, `metafile` and every import marked
 * external, so esbuild parses each file and records every static import, `export ... from`,
 * `require`, dynamic `import()` (and, for CommonJS output, `require.resolve`) without resolving
 * or reading anything else. Its warnings for a load whose argument is not a string literal, an
 * indirect `require` and a direct `eval` become findings. Nothing is written or executed.
 *
 * Then the same files are printed by esbuild (a second build, no bundling, output kept in
 * memory; see PRINT_OPTIONS), and the code-loading words of loading_words.ts are looked for in
 * that text (the second ruling on the reader, review BR2-1, BR2-2). A file esbuild cannot print
 * is refused like a file it cannot parse.
 */
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { type Printed, printedFindings, sourceLines } from "./loading_words.js";
import { isInside } from "./project.js";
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
interface Location {
	readonly file: string;
	readonly line: number;
	readonly column: number;
	readonly length: number;
	readonly lineText: string;
}
interface Message {
	readonly id: string;
	readonly text: string;
	readonly location: Location | null;
}
interface Metafile {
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
interface Esbuild {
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

/** A `#!` line is not code; it is blanked (same length, so offsets keep) before the word scan. */
function withoutHashbang(code: string): string {
	return code.startsWith("#!")
		? code.replace(/^#![^\n]*/, (line) => " ".repeat(line.length))
		: code;
}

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

function errorsOf(error: unknown): Message[] {
	const errors = (error as { errors?: unknown }).errors;
	return Array.isArray(errors) ? (errors as Message[]) : [];
}

/** esbuild's lines (1-based; \n, \r\n, \r, U+2028, U+2029) as [start, end) offsets. */
function lineSpans(text: string): Array<[number, number]> {
	const spans: Array<[number, number]> = [];
	let start = 0;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c === "\n" || c === "\r" || c === "\u2028" || c === "\u2029") {
			spans.push([start, i]);
			if (c === "\r" && text[i + 1] === "\n") i++;
			start = i + 1;
		}
	}
	spans.push([start, text.length]);
	return spans;
}

/** Replace each located argument (bytes on its line) by `_` plus its line breaks. */
function blankSpans(
	text: string,
	locations: readonly Location[],
): string | undefined {
	const lines = lineSpans(text);
	const cuts: Array<[number, number]> = [];
	for (const loc of locations) {
		const span = lines[loc.line - 1];
		if (span === undefined) return undefined;
		const lineText = text.slice(span[0], span[1]);
		if (lineText !== loc.lineText) return undefined;
		const from = span[0] + charsIn(lineText, loc.column);
		let to = from;
		let bytes = 0;
		while (to < text.length && bytes < loc.length) {
			const cp = text.codePointAt(to) as number;
			bytes += Buffer.byteLength(String.fromCodePoint(cp));
			to += cp > 0xffff ? 2 : 1;
		}
		if (bytes !== loc.length) return undefined;
		cuts.push([from, to]);
	}
	let out = text;
	for (const [from, to] of cuts.sort((a, b) => b[0] - a[0])) {
		const breaks = out.slice(from, to).replace(/[^\n\r\u2028\u2029]/g, "");
		out = `${out.slice(0, from)}_${breaks}${out.slice(to)}`;
	}
	return out;
}

/** The number of UTF-16 units in the first `bytes` UTF-8 bytes of `line`. */
function charsIn(line: string, bytes: number): number {
	let used = 0;
	let i = 0;
	while (i < line.length && used < bytes) {
		const cp = line.codePointAt(i) as number;
		used += Buffer.byteLength(String.fromCodePoint(cp));
		i += cp > 0xffff ? 2 : 1;
	}
	return i;
}

// --- loading tsx's own esbuild ------------------------------------------------------------

export type ReaderLoad =
	| { readonly ok: true; readonly reader: EsbuildReader }
	| { readonly ok: false; readonly problem: string };

const loads = new Map<string, ReaderLoad>();

/** Shut down every esbuild service this process started, so it can exit at once. */
export async function stopReaders(): Promise<void> {
	for (const load of loads.values()) if (load.ok) await load.reader.stop();
}

const readJson = (path: string): Record<string, unknown> | undefined => {
	try {
		const value: unknown = JSON.parse(readFileSync(path, "utf8"));
		return value !== null && typeof value === "object"
			? (value as Record<string, unknown>)
			: undefined;
	} catch {
		return undefined;
	}
};
const asRecord = (v: unknown): Record<string, unknown> | undefined =>
	v !== null && typeof v === "object"
		? (v as Record<string, unknown>)
		: undefined;

/**
 * Load the esbuild that `<toolchainRoot>/node_modules/tsx` depends on (cached per root for the
 * process). Nothing in the toolchain is executed until every check before `require` passes.
 */
export function loadReader(toolchainRoot: string): ReaderLoad {
	let load = loads.get(toolchainRoot);
	if (load === undefined) {
		load = decideReader(toolchainRoot);
		loads.set(toolchainRoot, load);
	}
	return load;
}

function decideReader(root: string): ReaderLoad {
	const no = (problem: string): ReaderLoad => ({ ok: false, problem });
	let modules: string;
	try {
		modules = realpathSync.native(join(root, "node_modules"));
	} catch {
		return no(
			`tsx is not installed: ${join(root, "node_modules")} does not exist`,
		);
	}
	let tsxManifest: string;
	try {
		tsxManifest = realpathSync.native(
			join(root, "node_modules", "tsx", "package.json"),
		);
	} catch {
		return no("tsx is not installed at node_modules/tsx");
	}
	if (!isInside(tsxManifest, modules))
		return no(
			`node_modules/tsx really is ${dirname(tsxManifest)}, outside node_modules`,
		);
	const tsxVersion = readJson(tsxManifest)?.version;
	if (typeof tsxVersion !== "string")
		return no("node_modules/tsx/package.json has no version");
	// Node's node_modules lookup from tsx's real folder, by hand: require.resolve would also
	// consult NODE_PATH (pnpm's bin shims set it), which can name some other esbuild.
	let home: string | undefined;
	for (let dir = dirname(tsxManifest); ; dir = dirname(dir)) {
		const candidate = join(dir, "node_modules", "esbuild");
		if (readJson(join(candidate, "package.json"))?.name === "esbuild") {
			home = candidate;
			break;
		}
		if (dirname(dir) === dir) break;
	}
	if (home === undefined)
		return no(`tsx's esbuild cannot be found from ${dirname(tsxManifest)}`);
	const manifest = readJson(join(home, "package.json"));
	if (manifest === undefined || typeof manifest.version !== "string")
		return no(`${join(home, "package.json")} has no version`);
	const real = realpathSync.native(home);
	if (!isInside(real, modules))
		return no(`tsx's esbuild really is ${real}, outside node_modules`);
	let lock: Record<string, unknown> | undefined;
	try {
		lock = asRecord(
			parseYaml(readFileSync(join(root, "pnpm-lock.yaml"), "utf8")),
		);
	} catch {
		lock = undefined;
	}
	if (lock === undefined) return no("pnpm-lock.yaml is missing or unreadable");
	const entries = asRecord(lock.snapshots) ?? asRecord(lock.packages) ?? {};
	const key = Object.keys(entries).find(
		(k) => k === `tsx@${tsxVersion}` || k.startsWith(`tsx@${tsxVersion}(`),
	);
	const pinned = asRecord(
		asRecord(key ? entries[key] : undefined)?.dependencies,
	)?.esbuild;
	if (typeof pinned !== "string")
		return no(`pnpm-lock.yaml pins no esbuild for tsx@${tsxVersion}`);
	const pinnedVersion = pinned.replace(/\(.*$/, "");
	if (pinnedVersion !== manifest.version)
		return no(
			`tsx's esbuild is ${manifest.version}, but pnpm-lock.yaml pins esbuild ${pinnedVersion} for tsx@${tsxVersion}`,
		);
	const main = typeof manifest.main === "string" ? manifest.main : "index.js";
	let esbuild: Esbuild;
	try {
		esbuild = createRequire(tsxManifest)(join(real, main)) as Esbuild;
	} catch (error) {
		return no(
			`tsx's esbuild cannot be loaded (${error instanceof Error ? error.message.split("\n")[0] : String(error)})`,
		);
	}
	if (
		esbuild.version !== manifest.version ||
		typeof esbuild.buildSync !== "function"
	)
		return no(
			`the esbuild loaded from ${real} reports version ${String(esbuild.version)}, its package.json ${manifest.version}`,
		);
	return { ok: true, reader: new EsbuildReader(esbuild) };
}
