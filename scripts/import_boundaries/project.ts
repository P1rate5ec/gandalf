/**
 * The project's configuration as the import-boundary check needs it (D-030, BC-1, BC-7):
 * package.json, pnpm-lock.yaml, tsconfig paths, and the rule that decides whether a
 * third-party package is trusted. A file that cannot be read is recorded as a problem (the
 * check reports it as `unparseable`); it never throws.
 */
import {
	lstatSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
} from "node:fs";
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

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
	typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;

/** Read and parse a JSON file; undefined when absent, a problem when unreadable. */
function readJsonFile(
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

// --- package trust (BC-7) ---------------------------------------------------------------

const GROUPS = [
	"dependencies",
	"devDependencies",
	"optionalDependencies",
] as const;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
/** A registry range or dist-tag: no protocol (file:, link:, workspace:, git+, npm:), no path, no URL. */
const isRegistryRange = (spec: string): boolean =>
	!/[:/\\]/.test(spec) && /^[\w.*^~<>=|\s+-]+$/.test(spec);

export type Trust =
	| { readonly ok: true; readonly group: (typeof GROUPS)[number] }
	| { readonly ok: false; readonly reason: string };
const trustCache = new Map<string, Trust>();
export const resetTrustCache = (): void => trustCache.clear();

/**
 * A package is trusted when it is declared in package.json with a registry range, pinned in
 * pnpm-lock.yaml to a registry tarball with an integrity hash and not patched, found at the
 * project's own `node_modules/<name>`, really located inside `node_modules`, and its installed
 * package.json carries the locked name and version. Works for pnpm's isolated layout (whatever
 * the virtual-store folder is called, including peer-suffixed and hash-shortened names) and for
 * a hoisted layout.
 */
export function trustPackage(
	cfg: ProjectConfig,
	name: string,
	found: string,
): Trust {
	const key = `${name}\0${found}`;
	let trust = trustCache.get(key);
	if (trust === undefined) {
		trust = decideTrust(cfg, name, found);
		trustCache.set(key, trust);
	}
	return trust;
}

function decideTrust(cfg: ProjectConfig, name: string, found: string): Trust {
	const no = (reason: string): Trust => ({ ok: false, reason });
	if (cfg.manifest === undefined)
		return no("package.json is missing or unreadable");
	let group: (typeof GROUPS)[number] | undefined;
	let declared: unknown;
	for (const g of GROUPS) {
		const deps = asRecord(cfg.manifest[g]);
		if (deps !== undefined && name in deps) {
			group = g;
			declared = deps[name];
			break;
		}
	}
	if (group === undefined) return no("it is not declared in package.json");
	if (typeof declared !== "string" || !isRegistryRange(declared))
		return no(
			`package.json declares it as "${String(declared)}", not a registry version range`,
		);
	if (cfg.lock === undefined)
		return no("pnpm-lock.yaml is missing or unreadable");
	const importers = asRecord(cfg.lock.importers);
	const importer =
		importers === undefined ? cfg.lock : asRecord(importers["."]);
	const entry = asRecord(asRecord(importer?.[group])?.[name]);
	if (entry === undefined) return no("it is not in pnpm-lock.yaml");
	if (entry.specifier !== undefined && entry.specifier !== declared)
		return no(
			`pnpm-lock.yaml has "${String(entry.specifier)}" where package.json has "${declared}"`,
		);
	const locked = String(entry.version ?? "");
	const version = locked.replace(/\(.*$/, "");
	if (!SEMVER.test(version))
		return no(`pnpm-lock.yaml locks it to "${locked}", not a registry version`);
	const packages = asRecord(cfg.lock.packages) ?? {};
	const pkg = asRecord(
		packages[`${name}@${version}`] ??
			packages[`/${name}@${version}`] ??
			packages[`/${name}/${version}`],
	);
	const resolution = asRecord(pkg?.resolution);
	if (
		resolution === undefined ||
		typeof resolution.integrity !== "string" ||
		resolution.tarball !== undefined ||
		resolution.directory !== undefined ||
		resolution.repo !== undefined ||
		resolution.type !== undefined
	)
		return no(
			`pnpm-lock.yaml does not pin ${name}@${version} to a registry tarball with an integrity hash`,
		);
	const patched = asRecord(cfg.lock.patchedDependencies) ?? {};
	if (Object.keys(patched).some((k) => k === name || k.startsWith(`${name}@`)))
		return no("pnpm-lock.yaml patches it (patchedDependencies)");
	const expected = join(cfg.root, "node_modules", ...name.split("/"));
	if (found !== expected)
		return no(
			`it resolves from ${display(cfg.root, found)}, not the project's node_modules/${name} (a local folder shadows the package)`,
		);
	const real = realOf(found);
	if (!isInside(real, join(cfg.root, "node_modules")))
		return no(
			`node_modules/${name} really is ${display(cfg.root, real)}, outside node_modules`,
		);
	const installed = readJsonFile(cfg.root, join(real, "package.json"), []);
	if (installed?.name !== name || installed?.version !== version)
		return no(
			`the installed package.json says ${String(installed?.name)}@${String(installed?.version)}, the lockfile ${name}@${version}`,
		);
	return { ok: true, group };
}

/**
 * Links into the project (review BR-11): a `link:` or `file:` dependency whose target lies in
 * the project, or a link anywhere in node_modules (the top level, scopes, and pnpm's store
 * folders) whose real target is in the project but outside node_modules. Such a "package" is
 * project code wearing a package name, so it is refused whether or not anything imports it.
 */
export function linksIntoProject(cfg: ProjectConfig): ConfigProblem[] {
	const root = cfg.root;
	const modules = join(root, "node_modules");
	const out: ConfigProblem[] = [];
	for (const group of GROUPS) {
		const deps = asRecord(cfg.manifest?.[group]) ?? {};
		for (const [name, spec] of Object.entries(deps)) {
			if (typeof spec !== "string") continue;
			const m = /^(link|file):(.*)$/.exec(spec);
			if (m === null) continue;
			const target = realOf(resolve(root, m[2] as string));
			if (isInside(target, root))
				out.push({
					file: "package.json",
					message: `${name} is declared as "${spec}", which points into the project`,
				});
		}
	}
	const linkIn = (dir: string): void => {
		let names: string[];
		try {
			names = readdirSync(dir);
		} catch {
			return;
		}
		for (const name of names.sort()) {
			const path = join(dir, name);
			if (name.startsWith("@")) {
				linkIn(path);
				continue;
			}
			let link = false;
			try {
				link = lstatSync(path).isSymbolicLink();
			} catch {
				continue;
			}
			if (!link) continue;
			const real = realOf(path);
			if (isInside(real, root) && !isInside(real, modules))
				out.push({
					file: display(root, path),
					message: `the link really is ${display(root, real)}, project code outside node_modules`,
				});
		}
	};
	linkIn(modules);
	let store: string[] = [];
	try {
		store = readdirSync(join(modules, ".pnpm"));
	} catch {
		store = [];
	}
	for (const folder of store.sort())
		linkIn(join(modules, ".pnpm", folder, "node_modules"));
	return out;
}
