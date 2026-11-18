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
// Sweep SB-3: split for size, no change of behaviour. The reader is in esbuild_read.ts, its types
// in esbuild_types.ts and its text helpers in esbuild_text.ts; this file loads tsx's esbuild.
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { parse as parseYaml } from "yaml";
import { EsbuildReader } from "./esbuild_read.js";
import type { Esbuild } from "./esbuild_types.js";
import { isInside } from "./project.js";

export { EsbuildReader } from "./esbuild_read.js";
export type {
	EsbuildFinding,
	EsbuildKind,
	EsbuildRead,
	EsbuildRef,
} from "./esbuild_types.js";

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
