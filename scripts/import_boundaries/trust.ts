/**
 * Package trust (D-030, BC-7) and links into the project (review BR-11), split out of
 * project.ts (sweep SB-3; no change of behaviour). See project.ts.
 */
import { lstatSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
	asRecord,
	type ConfigProblem,
	display,
	isInside,
	type ProjectConfig,
	readJsonFile,
	realOf,
} from "./project.js";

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
