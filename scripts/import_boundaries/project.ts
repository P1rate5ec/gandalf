/**
 * The project's configuration as the import-boundary check needs it (D-030, BC-1, BC-7):
 * package.json, pnpm-lock.yaml, tsconfig paths, and the rule that decides whether a
 * third-party package is trusted. A file that cannot be read is recorded as a problem (the
 * check reports it as `unparseable`); it never throws.
 *
 * Sweep SB-3: the package-trust rule (BC-7) and the links into the project (BR-11) are in
 * trust.ts; split for size, no change of behaviour.
 */
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parse as parseYaml } from "yaml";

export interface ConfigProblem {
	/** Project-relative posix path of the file. */
	readonly file: string;
	readonly message: string;
}

export interface TsPaths {
	/** Folder the `paths` targets are resolved against (baseUrl, else the declaring config's folder). */
	readonly base: string;
	readonly paths: Readonly<Record<string, readonly string[]>>;
}

export interface ProjectConfig {
	readonly root: string;
	readonly manifest: Record<string, unknown> | undefined;
	readonly lock: Record<string, unknown> | undefined;
	readonly tsPaths: TsPaths | undefined;
	/** A bare `baseUrl`: bare specifiers are also tried as paths under it. */
	readonly baseUrl: string | undefined;
	readonly problems: ConfigProblem[];
}

export type Kind = "file" | "dir" | undefined;
const kinds = new Map<string, Kind>();
/** The kind of what `path` points to (symlinks followed), cached for one run. */
export function kindOf(path: string): Kind {
	if (kinds.has(path)) return kinds.get(path);
	let kind: Kind;
	try {
		const s = statSync(path);
		kind = s.isFile() ? "file" : s.isDirectory() ? "dir" : undefined;
	} catch {
		kind = undefined;
	}
	kinds.set(path, kind);
	return kind;
}
const reals = new Map<string, string>();
/** The on-disk real path (symlinks and letter case resolved). */
export function realOf(path: string): string {
	let real = reals.get(path);
	if (real === undefined) {
		try {
			real = realpathSync.native(path);
		} catch {
			real = path;
		}
		reals.set(path, real);
	}
	return real;
}
/** Forget cached file-system answers (each check run starts fresh). */
export function resetFsCache(): void {
	kinds.clear();
	reals.clear();
}

export const isInside = (path: string, folder: string): boolean => {
	const rel = relative(folder, path);
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

export const toPosix = (path: string): string => path.split(sep).join("/");
/** Project-relative posix path, or the absolute path when outside the project. */
export const display = (root: string, path: string): string =>
	isInside(path, root) ? toPosix(relative(root, path)) || "." : toPosix(path);

/** JSON with comments and trailing commas (tsconfig). */
export function parseJsonc(text: string): unknown {
	let out = "";
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c === '"') {
			const start = i;
			for (i++; i < text.length && text[i] !== '"'; i++)
				if (text[i] === "\\") i++;
			out += text.slice(start, i + 1);
		} else if (c === "/" && text[i + 1] === "/") {
			while (i < text.length && text[i] !== "\n") i++;
			out += "\n";
		} else if (c === "/" && text[i + 1] === "*") {
			const end = text.indexOf("*/", i + 2);
			if (end === -1) throw new Error("an unterminated comment");
			i = end + 1;
		} else out += c;
	}
	return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

export const asRecord = (
	value: unknown,
): Record<string, unknown> | undefined =>
	typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;

/** Read and parse a JSON file; undefined when absent, a problem when unreadable. */
export function readJsonFile(
	root: string,
	file: string,
	problems: ConfigProblem[],
	jsonc = false,
): Record<string, unknown> | undefined {
	if (kindOf(file) !== "file") return undefined;
	try {
		const text = readFileSync(file, "utf8");
		const value = jsonc ? parseJsonc(text) : JSON.parse(text);
		const record = asRecord(value);
		if (record === undefined) throw new Error("not a JSON object");
		return record;
	} catch (error) {
		problems.push({
			file: display(root, file),
			message: `cannot be read: ${error instanceof Error ? error.message : String(error)}; fix the file (the check fails closed until it parses)`,
		});
		return undefined;
	}
}

interface TsState {
	baseUrl?: string;
	paths?: Record<string, string[]>;
	pathsDir?: string;
}

function loadTsconfig(
	root: string,
	file: string,
	problems: ConfigProblem[],
	seen: Set<string>,
): TsState {
	if (seen.has(file)) {
		problems.push({
			file: display(root, file),
			message: "extends itself in a cycle",
		});
		return {};
	}
	seen.add(file);
	const json = readJsonFile(root, file, problems, true);
	if (json === undefined) return {};
	const state: TsState = {};
	const parents = json.extends === undefined ? [] : [json.extends].flat();
	for (const parent of parents) {
		if (typeof parent !== "string") {
			problems.push({
				file: display(root, file),
				message: "has an extends that is not a string",
			});
			continue;
		}
		const target = resolveExtends(root, dirname(file), parent);
		if (target === undefined) {
			problems.push({
				file: display(root, file),
				message: `extends "${parent}", which cannot be found`,
			});
			continue;
		}
		Object.assign(state, loadTsconfig(root, target, problems, seen));
	}
	const options = asRecord(json.compilerOptions) ?? {};
	if (typeof options.baseUrl === "string")
		state.baseUrl = resolve(dirname(file), options.baseUrl);
	const paths = asRecord(options.paths);
	if (paths !== undefined) {
		state.paths = {};
		for (const [key, targets] of Object.entries(paths))
			if (Array.isArray(targets))
				state.paths[key] = targets.filter(
					(t): t is string => typeof t === "string",
				);
		state.pathsDir = dirname(file);
	}
	return state;
}

function resolveExtends(
	root: string,
	from: string,
	spec: string,
): string | undefined {
	const candidates: string[] = [];
	if (spec.startsWith(".") || isAbsolute(spec)) {
		const p = resolve(from, spec);
		candidates.push(p, `${p}.json`);
	} else {
		for (let dir = from; ; dir = dirname(dir)) {
			const p = join(dir, "node_modules", spec);
			candidates.push(p, `${p}.json`, join(p, "tsconfig.json"));
			if (dir === dirname(dir) || !isInside(dir, root)) break;
		}
	}
	const found = candidates.find((c) => kindOf(c) === "file");
	// TypeScript resolves a package's config through symlinks, as it does modules.
	return found === undefined || spec.startsWith(".") || isAbsolute(spec)
		? found
		: realOf(found);
}

export function loadProject(root: string): ProjectConfig {
	const problems: ConfigProblem[] = [];
	const manifest = readJsonFile(root, join(root, "package.json"), problems);
	let lock: Record<string, unknown> | undefined;
	const lockFile = join(root, "pnpm-lock.yaml");
	if (kindOf(lockFile) === "file") {
		try {
			lock = asRecord(parseYaml(readFileSync(lockFile, "utf8")));
			if (lock === undefined) throw new Error("not a YAML mapping");
		} catch (error) {
			lock = undefined;
			problems.push({
				file: "pnpm-lock.yaml",
				message: `cannot be read: ${error instanceof Error ? error.message : String(error)}`,
			});
		}
	}
	const ts = loadTsconfig(
		root,
		join(root, "tsconfig.json"),
		problems,
		new Set(),
	);
	const base = ts.baseUrl ?? ts.pathsDir;
	return {
		root,
		manifest,
		lock,
		tsPaths:
			ts.paths !== undefined && base !== undefined
				? { base, paths: ts.paths }
				: undefined,
		baseUrl: ts.baseUrl,
		problems,
	};
}
