/**
 * Specifier resolution for the import-boundary check (D-030, BC-1, BC-7). It follows Node
 * (ESM and CommonJS), TypeScript `NodeNext` and `tsx`, and where they differ it keeps every
 * file any of them could load (a safe superset): `.js` written for `.ts`, extensionless paths
 * and directory index files (tsx, CommonJS), `package.json` `imports` and `exports` with every
 * condition, self-reference, tsconfig `paths` and `baseUrl`, `file:` URLs, absolute paths,
 * percent-encoding, query strings, and both the listed and the real folder of a symlinked file.
 * Real paths come from `realpathSync.native`, so letter case is the one on disk.
 */
// Sweep SB-3: file and package-manifest lookup is in package_files.ts; split for size, no change
// of behaviour.
import { isBuiltin } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	filesFor,
	findPackage,
	type Located,
	manifestAt,
	PACKAGE_NAME,
	packageEntry,
	scopeOf,
	targets,
} from "./package_files.js";
import { isInside, type ProjectConfig, realOf } from "./project.js";
import type { ModuleRef } from "./scan.js";
import { trustPackage } from "./trust.js";

export {
	filesFor,
	type Located,
	resetManifestCache,
} from "./package_files.js";

export type Outcome =
	| { readonly kind: "builtin"; readonly name: string }
	| { readonly kind: "file"; readonly at: Located }
	| {
			readonly kind: "package";
			readonly name: string;
			/** Declared only in devDependencies. */
			readonly dev: boolean;
	  }
	| {
			readonly kind: "untrusted";
			readonly name: string;
			readonly reason: string;
			readonly files: readonly Located[];
	  }
	| { readonly kind: "problem"; readonly reason: string };
export class Resolver {
	constructor(private readonly cfg: ProjectConfig) {}

	/** Every outcome a reference may have from a file reached under `importer`'s paths. */
	resolve(importer: readonly Located[], ref: ModuleRef): Outcome[] {
		const spec = ref.specifier;
		const dirs = [
			...new Set(
				importer.flatMap((at) => [dirname(at.real), dirname(at.listed)]),
			),
		];
		if (spec === "") return [{ kind: "problem", reason: "an empty specifier" }];
		if (ref.form !== "reference-path" && isBuiltin(spec))
			return [
				{
					kind: "builtin",
					name: spec.startsWith("node:") ? spec : `node:${spec}`,
				},
			];
		if (spec.startsWith("node:"))
			return [
				{ kind: "problem", reason: `${spec} is not a Node built-in module` },
			];
		if (/^file:/i.test(spec)) {
			try {
				return this.paths(filesFor(fileURLToPath(new URL(spec))));
			} catch (error) {
				return [
					{
						kind: "problem",
						reason: `an unreadable file: URL (${String(error)})`,
					},
				];
			}
		}
		if (/^[a-z][a-z\d+.-]*:/i.test(spec))
			return [
				{
					kind: "problem",
					reason:
						"a URL import (data:, http: and the like) loads code the check cannot see",
				},
			];
		if (
			ref.form === "reference-path" ||
			/^(?:\.\.?(?:[/\\]|$)|\/)/.test(spec)
		) {
			const found = new Map<string, Located>();
			for (const dir of dirs) {
				for (const f of filesFor(resolve(dir, spec))) found.set(f.real, f);
				try {
					const url = new URL(spec, pathToFileURL(join(dir, "x")));
					url.search = "";
					url.hash = "";
					for (const f of filesFor(fileURLToPath(url))) found.set(f.real, f);
				} catch {
					// not a valid URL reading (for example an encoded slash): the path reading stands
				}
			}
			return this.paths([...found.values()]);
		}
		if (spec.startsWith("#")) return this.imports(dirs, spec);
		return this.bare(dirs, ref);
	}

	private paths(found: readonly Located[]): Outcome[] {
		return found.length === 0
			? [{ kind: "problem", reason: "no file exists for it" }]
			: found.map((at) => ({ kind: "file", at }));
	}

	private imports(dirs: readonly string[], spec: string): Outcome[] {
		const out: Outcome[] = [];
		for (const dir of dirs) {
			const scope = scopeOf(dir);
			if (scope === undefined) continue;
			for (const target of targets(manifestAt(scope)?.imports, spec, true)) {
				if (target.startsWith("./"))
					out.push(...this.paths(filesFor(resolve(scope, target))));
				else if (
					!target.startsWith("#") &&
					!target.startsWith("/") &&
					!target.startsWith(".")
				)
					out.push(
						...this.bare([scope], {
							form: "import",
							specifier: target,
							offset: 0,
							line: 0,
							typeOnly: false,
						}),
					);
			}
		}
		const good = out.filter((o) => o.kind !== "problem");
		return good.length > 0
			? good
			: [
					{
						kind: "problem",
						reason: `no package.json "imports" entry maps ${spec}`,
					},
				];
	}

	private bare(dirs: readonly string[], ref: ModuleRef): Outcome[] {
		const spec = ref.specifier;
		const parts = spec.split("/");
		const name = spec.startsWith("@")
			? parts.slice(0, 2).join("/")
			: (parts[0] as string);
		const rest = parts.slice(spec.startsWith("@") ? 2 : 1);
		const subpath = rest.length === 0 ? "." : `./${rest.join("/")}`;
		const out: Outcome[] = [];

		if (
			!PACKAGE_NAME.test(name) ||
			/[%\\]/.test(spec) ||
			rest.some((s) => s === "." || s === ".." || s === "")
		) {
			// CommonJS joins such a specifier onto each node_modules folder as a plain path.
			const files: Located[] = [];
			for (const dir of dirs)
				for (let d = dir; ; d = dirname(d)) {
					files.push(...filesFor(resolve(d, "node_modules", spec)));
					if (d === dirname(d)) break;
				}
			return [
				{
					kind: "untrusted",
					name,
					reason:
						"the specifier is not a plain package name and subpath (it has . or .. segments, % or \\)",
					files,
				},
			];
		}

		// Self-reference by the package's own name (only with exports, as in Node).
		for (const dir of dirs) {
			const scope = scopeOf(dir);
			const manifest = scope === undefined ? null : manifestAt(scope);
			if (
				scope !== undefined &&
				manifest?.name === name &&
				manifest.exports !== undefined
			) {
				const files = packageEntry(scope, subpath);
				out.push(...(files.length > 0 ? this.paths(files) : []));
			}
		}

		// tsconfig paths and baseUrl, for files of the project (tsx and tsc honour them).
		const insideProject = dirs.some(
			(d) =>
				isInside(d, this.cfg.root) && !d.includes(`${"/"}node_modules${"/"}`),
		);
		if (insideProject && this.cfg.tsPaths !== undefined) {
			for (const target of targets(this.cfg.tsPaths.paths, spec, true))
				for (const f of filesFor(resolve(this.cfg.tsPaths.base, target)))
					out.push({ kind: "file", at: f });
		}
		if (insideProject && this.cfg.baseUrl !== undefined)
			for (const f of filesFor(resolve(this.cfg.baseUrl, spec)))
				out.push({ kind: "file", at: f });

		// node_modules, from every folder the importer is reached under.
		const typesName = name.startsWith("@")
			? `@types/${name.slice(1).replace("/", "__")}`
			: `@types/${name}`;
		for (const dir of dirs) {
			let pkgName = name;
			let found = findPackage(dir, name);
			if (
				found === undefined &&
				(ref.typeOnly || ref.form === "reference-types")
			) {
				pkgName = typesName;
				found = findPackage(dir, typesName);
			}
			if (found === undefined) continue;
			// Node resolves a package's entry from its real folder; tsx with symlinks kept, from the link.
			const entry = pkgName === name ? subpath : ".";
			const files = [
				...new Map(
					[
						...packageEntry(realOf(found), entry),
						...packageEntry(found, entry),
					].map((f) => [f.real, f] as const),
				).values(),
			];
			const declared = trustPackage(this.cfg, pkgName, found);
			const home = realOf(found);
			const escaping = files.find((f) => !isInside(f.real, home));
			// A main or exports target outside the package is code the package does not own.
			const trust =
				declared.ok && escaping !== undefined
					? {
							ok: false as const,
							reason: "an entry point of the package lies outside its folder",
						}
					: declared;
			if (!trust.ok)
				out.push({
					kind: "untrusted",
					name: pkgName,
					reason: trust.reason,
					files,
				});
			else if (files.length === 0 && !ref.typeOnly)
				out.push({
					kind: "problem",
					reason: `${pkgName} does not serve ${subpath}`,
				});
			else
				out.push({
					kind: "package",
					name: pkgName,
					dev: trust.ok && trust.group === "devDependencies",
				});
		}
		if (out.length === 0)
			return [
				{
					kind: "problem",
					reason: `no package named ${name} is installed, and no paths entry maps it`,
				},
			];
		return out;
	}
}
