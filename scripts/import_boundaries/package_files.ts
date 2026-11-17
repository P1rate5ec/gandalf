/**
 * Files and package manifests for specifier resolution (split out of resolve.ts, sweep SB-3; no
 * change of behaviour): which files a path may name, Node's `exports` / `imports` target matching
 * over every condition, a package folder's entry files, the package scope of a folder, and where
 * a bare package name is installed. See resolve.ts.
 */
import { readFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { kindOf, parseJsonc, realOf } from "./project.js";

export interface Located {
	/** The path as reached (symlinks not followed). */
	readonly listed: string;
	/** The real path on disk. */
	readonly real: string;
}

const EXTENSIONS = [
	".ts",
	".tsx",
	".mts",
	".cts",
	".d.ts",
	".d.mts",
	".d.cts",
	".js",
	".jsx",
	".mjs",
	".cjs",
	".json",
	".node",
];
const SWAPS: Readonly<Record<string, readonly string[]>> = {
	".js": [".ts", ".tsx", ".d.ts"],
	".jsx": [".tsx", ".ts", ".d.ts"],
	".mjs": [".mts", ".d.mts"],
	".cjs": [".cts", ".d.cts"],
};
/** Every condition any of Node, tsx or TypeScript may pick. */
const CONDITIONS = new Set([
	"node",
	"import",
	"require",
	"module-sync",
	"default",
	"types",
	"node-addons",
	"development",
	"production",
]);

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
	typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;

const manifests = new Map<string, Record<string, unknown> | null>();
export function manifestAt(dir: string): Record<string, unknown> | null {
	const file = join(dir, "package.json");
	if (!manifests.has(file)) {
		let value: Record<string, unknown> | null = null;
		if (kindOf(file) === "file") {
			try {
				value = asRecord(parseJsonc(readFileSync(file, "utf8"))) ?? {};
			} catch {
				value = {};
			}
		}
		manifests.set(file, value);
	}
	return manifests.get(file) ?? null;
}
export const resetManifestCache = (): void => manifests.clear();

/** Every existing file a path may name, with extension substitution and directory resolution. */
export function filesFor(path: string, depth = 0): Located[] {
	const found = new Map<string, Located>();
	const add = (p: string) => {
		if (kindOf(p) === "file" && !found.has(realOf(p)))
			found.set(realOf(p), { listed: p, real: realOf(p) });
	};
	add(path);
	const ext = extname(path);
	for (const swap of SWAPS[ext] ?? []) add(path.slice(0, -ext.length) + swap);
	for (const e of EXTENSIONS) add(path + e);
	if (kindOf(path) === "dir" && depth < 4) {
		const main = manifestAt(path)?.main;
		if (typeof main === "string")
			for (const f of filesFor(resolve(path, main), depth + 1))
				found.set(f.real, f);
		for (const e of EXTENSIONS) add(join(path, `index${e}`));
	}
	return [...found.values()];
}

/** Node's exports / imports target matching, over every condition (a superset). */
export function targets(map: unknown, key: string, imports: boolean): string[] {
	let table = asRecord(map);
	if (
		!imports &&
		(typeof map === "string" ||
			Array.isArray(map) ||
			(table !== undefined &&
				!Object.keys(table).some((k) => k.startsWith("."))))
	)
		table = { ".": map };
	if (table === undefined) return [];
	const expand = (target: unknown, star: string | undefined): string[] => {
		if (typeof target === "string")
			return [star === undefined ? target : target.replaceAll("*", star)];
		if (Array.isArray(target)) return target.flatMap((t) => expand(t, star));
		const conditions = asRecord(target);
		if (conditions === undefined) return [];
		return Object.entries(conditions)
			.filter(([c]) => CONDITIONS.has(c))
			.flatMap(([, t]) => expand(t, star));
	};
	const out: string[] = [];
	if (key in table && !key.includes("*"))
		out.push(...expand(table[key], undefined));
	for (const pattern of Object.keys(table)) {
		const star = pattern.indexOf("*");
		if (star === -1 || pattern.indexOf("*", star + 1) !== -1) continue;
		const prefix = pattern.slice(0, star);
		const suffix = pattern.slice(star + 1);
		if (
			key.length >= prefix.length + suffix.length &&
			key.startsWith(prefix) &&
			key.endsWith(suffix) &&
			key !== prefix
		)
			out.push(
				...expand(
					table[pattern],
					key.slice(prefix.length, key.length - suffix.length),
				),
			);
	}
	return out;
}

/** Files a package folder serves for a subpath ("." or "./x"), through exports or the legacy rules. */
export function packageEntry(dir: string, subpath: string): Located[] {
	const manifest = manifestAt(dir) ?? {};
	if (manifest.exports !== undefined && manifest.exports !== null) {
		return targets(manifest.exports, subpath, false)
			.filter((t) => t.startsWith("./"))
			.flatMap((t) => filesFor(resolve(dir, t)));
	}
	return filesFor(subpath === "." ? dir : resolve(dir, subpath));
}

/** The nearest package.json folder at or above `dir` (Node's package scope). */
export function scopeOf(dir: string): string | undefined {
	for (let d = dir; ; d = dirname(d)) {
		if (manifestAt(d) !== null) return d;
		if (basename(d) === "node_modules" || d === dirname(d)) return undefined;
	}
}

export function findPackage(dir: string, name: string): string | undefined {
	for (let d = dir; ; d = dirname(d)) {
		if (basename(d) !== "node_modules") {
			const candidate = join(d, "node_modules", ...name.split("/"));
			if (kindOf(candidate) === "dir") return candidate;
		}
		if (d === dirname(d)) return undefined;
	}
}

export const PACKAGE_NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i;
