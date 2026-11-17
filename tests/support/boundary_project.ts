// Temporary fixture projects for the import-boundary check (D-030, SEC-8). Every fixture is a
// tree of small inert text files under the system temp folder; nothing in it is ever executed.
// Third-party packages are stubs laid out the way pnpm lays them out (or hoisted), declared in
// package.json and pinned in pnpm-lock.yaml, so the check's package-trust rule sees an
// ordinary install.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export interface StubPackage {
	readonly version?: string;
	/** Which package.json group declares it (default dependencies). */
	readonly group?: "dependencies" | "devDependencies" | "optionalDependencies";
	/** The range written in package.json (default `^<version>`). */
	readonly declared?: string;
	/** The `version:` written in the lockfile importer (default the version, maybe with a peer suffix). */
	readonly lockVersion?: string;
	/** Peer-dependency suffix pnpm appends, for example `(zod@4.6.7)`. */
	readonly peerSuffix?: string;
	/** The `.pnpm` folder name (default derived from name, version and peers, like pnpm). */
	readonly storeFolder?: string;
	/** Extra files inside the package, relative to its folder. */
	readonly files?: Readonly<Record<string, string>>;
	/** The package's package.json (default: name, version, exports to index.js). */
	readonly manifest?: Readonly<Record<string, unknown>>;
	/** Leave it out of pnpm-lock.yaml. */
	readonly unlocked?: boolean;
	/** Leave it out of package.json. */
	readonly undeclared?: boolean;
	/** Leave it out of node_modules. */
	readonly notInstalled?: boolean;
	/** The `specifier:` written in the lockfile importer (default the declared range). */
	readonly lockSpecifier?: string;
	/** The `resolution:` written in the lockfile (default a registry integrity hash). */
	readonly lockResolution?: string;
}

export interface ProjectSpec {
	readonly files: Readonly<Record<string, string>>;
	/** Packages to install; every bare specifier found in `files` is also installed unless `autoPackages` is false. */
	readonly packages?: Readonly<Record<string, StubPackage>>;
	readonly autoPackages?: boolean;
	readonly layout?: "isolated" | "hoisted";
	/** Symlinks to create: link path (relative to the root) to target (as written into the link). */
	readonly symlinks?: Readonly<Record<string, string>>;
	/** Write no package.json / no pnpm-lock.yaml. */
	readonly noPackageJson?: boolean;
	readonly noLockfile?: boolean;
	/** Replace the generated lockfile text. */
	readonly lockfileText?: string;
	/** Extra top-level package.json fields (merged). */
	readonly packageJson?: Readonly<Record<string, unknown>>;
	/** Permission bits to set last (path relative to the root to mode, e.g. 0o444). */
	readonly modes?: Readonly<Record<string, number>>;
	/** Named pipes to create (paths relative to the root), with the system's mkfifo. */
	readonly fifos?: readonly string[];
}

const created: string[] = [];
const restored: Array<[string, number]> = [];
const running = new Set<ChildProcess>();

export interface CommandResult {
	/** The exit code, or null when a signal ended the process. */
	readonly status: number | null;
	readonly signal: NodeJS.Signals | null;
	readonly stdout: string;
	readonly stderr: string;
}

/**
 * Run a command and wait for it to exit by itself. There is no clock in here: the test's own
 * timeout is the only deadline, so a command that does not exit fails the test by its timeout,
 * whatever the machine's load. A command still running when the test ends is killed by
 * removeProjects.
 */
export function runToExit(
	command: string,
	args: readonly string[],
): Promise<CommandResult> {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
		running.add(child);
		let stdout = "";
		let stderr = "";
		child.stdout?.setEncoding("utf8").on("data", (c: string) => {
			stdout += c;
		});
		child.stderr?.setEncoding("utf8").on("data", (c: string) => {
			stderr += c;
		});
		child.on("error", (error) => {
			running.delete(child);
			reject(error);
		});
		child.on("close", (status, signal) => {
			running.delete(child);
			resolve({ status, signal, stdout, stderr });
		});
	});
}

/** Remove every fixture project made since the last call (use in afterEach). */
export function removeProjects(): void {
	for (const child of running) child.kill("SIGKILL");
	running.clear();
	for (const [path, mode] of restored.splice(0)) chmodSync(path, mode);
	for (const root of created.splice(0))
		rmSync(root, { recursive: true, force: true });
}

const BARE =
	/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"'./#][^"']*)["']/g;

/** Package names of the bare specifiers in the fixture's files (builtins excluded). */
export function barePackages(
	files: Readonly<Record<string, string>>,
): string[] {
	const names = new Set<string>();
	for (const content of Object.values(files)) {
		for (const match of content.matchAll(BARE)) {
			const spec = match[1] as string;
			if (isBuiltin(spec) || /^[a-z][a-z0-9+.-]*:/i.test(spec)) continue;
			const parts = spec.split("/");
			names.add(
				spec.startsWith("@")
					? parts.slice(0, 2).join("/")
					: (parts[0] as string),
			);
		}
	}
	return [...names].sort();
}

function write(root: string, rel: string, content: string): void {
	const abs = join(root, rel);
	mkdirSync(dirname(abs), { recursive: true });
	writeFileSync(abs, content);
}

const yamlKey = (key: string): string =>
	/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(key) ? key : `'${key}'`;

/** Build the fixture under a fresh temp folder and return its real path. */
export function makeProject(spec: ProjectSpec): string {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "boundaries-")));
	created.push(root);
	// `<<ROOT>>` in a fixture file stands for the project's absolute path (for file: URLs).
	for (const [rel, content] of Object.entries(spec.files))
		write(root, rel, content.replaceAll("<<ROOT>>", root));

	const packages: Record<string, StubPackage> = {};
	if (spec.autoPackages !== false)
		for (const name of barePackages(spec.files)) packages[name] = {};
	Object.assign(packages, spec.packages ?? {});

	const groups: Record<string, Record<string, string>> = {};
	const importer: Record<string, string[]> = {};
	const locked: string[] = [];
	for (const name of Object.keys(packages).sort()) {
		const pkg = packages[name] as StubPackage;
		const version = pkg.version ?? "1.0.0";
		const group = pkg.group ?? "dependencies";
		const declared = pkg.declared ?? `^${version}`;
		if (!pkg.undeclared) {
			groups[group] ??= {};
			(groups[group] as Record<string, string>)[name] = declared;
		}
		if (!pkg.unlocked) {
			importer[group] ??= [];
			(importer[group] as string[]).push(
				`      ${yamlKey(name)}:\n        specifier: ${pkg.lockSpecifier ?? declared}\n        version: ${pkg.lockVersion ?? `${version}${pkg.peerSuffix ?? ""}`}`,
			);
			locked.push(
				`  ${yamlKey(`${name}@${version}`)}:\n    resolution: ${pkg.lockResolution ?? `{integrity: sha512-${"A".repeat(86)}==}`}`,
			);
		}
		if (pkg.notInstalled) continue;
		const manifest = pkg.manifest ?? {
			name,
			version,
			type: "module",
			exports: { ".": "./index.js", "./*": "./index.js" },
		};
		const store =
			pkg.storeFolder ??
			`${name.replace("/", "+")}@${version}${(pkg.peerSuffix ?? "").replace(/\(([^)]*)\)/g, "_$1").replace(/\//g, "+")}`;
		const pkgDir =
			spec.layout === "hoisted"
				? join("node_modules", name)
				: join("node_modules", ".pnpm", store, "node_modules", name);
		write(root, join(pkgDir, "package.json"), JSON.stringify(manifest));
		write(root, join(pkgDir, "index.js"), "export const stub = 1;\n");
		for (const [rel, content] of Object.entries(pkg.files ?? {}))
			write(root, join(pkgDir, rel), content);
		if (spec.layout !== "hoisted") {
			const link = join(root, "node_modules", name);
			mkdirSync(dirname(link), { recursive: true });
			const depth = name.split("/").length - 1;
			symlinkSync(
				join(`${"../".repeat(depth)}`, ".pnpm", store, "node_modules", name),
				link,
			);
		}
	}

	if (!spec.noPackageJson) {
		write(
			root,
			"package.json",
			JSON.stringify(
				{
					name: "fixture-project",
					version: "0.0.0",
					private: true,
					type: "module",
					...groups,
					...(spec.packageJson ?? {}),
				},
				null,
				2,
			),
		);
	}
	if (!spec.noLockfile) {
		const importerText = Object.entries(importer)
			.map(([group, lines]) => `    ${group}:\n${lines.join("\n")}`)
			.join("\n");
		const text =
			spec.lockfileText ??
			`lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: true\n  excludeLinksFromLockfile: false\n\nimporters:\n\n  .:\n${importerText || "    {}"}\n\npackages:\n\n${locked.join("\n\n") || "  {}"}\n`;
		write(root, "pnpm-lock.yaml", text);
	}
	for (const [link, target] of Object.entries(spec.symlinks ?? {})) {
		const abs = join(root, link);
		mkdirSync(dirname(abs), { recursive: true });
		symlinkSync(target, abs);
	}
	for (const fifo of spec.fifos ?? []) {
		const abs = join(root, fifo);
		mkdirSync(dirname(abs), { recursive: true });
		execFileSync("mkfifo", [abs]);
	}
	for (const [rel, mode] of Object.entries(spec.modes ?? {})) {
		const abs = join(root, rel);
		restored.unshift([abs, statSync(abs).isDirectory() ? 0o755 : 0o644]);
		chmodSync(abs, mode);
	}
	return root;
}
