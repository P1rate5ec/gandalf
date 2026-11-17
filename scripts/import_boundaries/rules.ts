/**
 * The import-boundary rules (D-030, BC-9): one declarative table, each rule with its id, the
 * invariant it enforces (CLAUDE.md numbers, the architecture's module rules, or the D-030
 * requirement), what it says and what to do about it. The folder tables below say where each
 * layer, public root and owner area lives; a folder that is not in them is refused
 * (`src-layout`) until it is added here, so a new public entry cannot slip in unchecked.
 */

export interface Rule {
	readonly id: string;
	readonly invariant: string;
	readonly summary: string;
	readonly remedy: string;
}

export const RULES: readonly Rule[] = [
	{
		id: "domain-pure",
		invariant: "4, 5; architecture Modules; D-030 BC-8",
		summary:
			"src/domain imports only src/domain and zod, libphonenumber-js and yaml: no adapters, services, http, cli, db, Node built-ins (fs, net, http, child_process) or vendor SDK",
		remedy: "move the I/O to a service or adapter and pass the result in",
	},
	{
		id: "services-layer",
		invariant: "architecture Modules",
		summary:
			"src/services imports only domain, db, config, other services and adapter ports",
		remedy:
			"depend on an adapter port, or move the code to the layer that may import it",
	},
	{
		id: "tools-layer",
		invariant: "3; architecture Modules",
		summary:
			"src/tools imports only services, domain, tools, config and adapter ports",
		remedy: "reach the database or adapter through a service",
	},
	{
		id: "http-admin-layer",
		invariant: "architecture Modules",
		summary:
			"src/http/admin reads only through services, domain, config, adapter ports and itself",
		remedy: "add a read to an inspection service",
	},
	{
		id: "http-brain-layer",
		invariant: "1; architecture Modules",
		summary:
			"src/http/brain reaches only receptionist, tools, services, domain, config, http/shared, adapter ports and itself",
		remedy: "wire the dependency in the entrypoint (src/cli) and pass it in",
	},
	{
		id: "http-shared-layer",
		invariant: "architecture Modules",
		summary: "src/http/shared imports only itself and adapter ports",
		remedy: "keep shared HTTP helpers free of either surface",
	},
	{
		id: "owner-services-only",
		invariant: "1",
		summary:
			"src/services/owner is imported only from services/owner, owner, tools/owner and cli",
		remedy:
			"owner-only services are wired by an owner entrypoint, never by shared or public code",
	},
	{
		id: "vendor-sdk-only-in-adapters",
		invariant: "5; D-030 BC-8",
		summary:
			"a vendor SDK is imported only under src/adapters (this also covers src/evals)",
		remedy: "put the vendor call behind an adapter port",
	},
	{
		id: "db-packages-only-in-db-and-services",
		invariant: "architecture Modules",
		summary:
			"database packages (pg, pglite, drizzle) are imported only under src/db and src/services",
		remedy: "go through a service",
	},
	{
		id: "no-owner-from-public",
		invariant: "1; D-030 BC-4",
		summary:
			"no file reachable from a public root (receptionist, tools/public, http/brain, simulator, or a cli file that imports one of them) reaches owner code (owner, tools/owner, services/owner) through any chain of imports",
		remedy: "break the chain: owner code is wired only by an owner entrypoint",
	},
	{
		id: "public-no-code-loading",
		invariant: "1; D-030 BC-5",
		summary:
			"inside the public closure, no vm, worker_threads, child_process, module, cluster, inspector, repl or wasi, and no eval, Function, .constructor or process.dlopen: each can load code the import graph cannot see",
		remedy:
			"do it outside the public closure (a cli command), or ask for a reviewed exception in the rule table",
	},
	{
		id: "evals-no-owner",
		invariant: "1; D-030 BC-8",
		summary: "no file reachable from src/evals reaches owner code",
		remedy: "the evaluation harness tests the public path only",
	},
	{
		id: "evals-only-from-eval-cli",
		invariant: "D-030 BC-8",
		summary:
			"only src/cli/eval_callers.ts (and src/evals itself) imports src/evals; named exception: src/adapters/eval_models may import the ports file src/evals/ports.ts it implements",
		remedy: "run evaluations through pnpm eval:callers",
	},
	{
		id: "evals-data-only-in-evals",
		invariant: "D-030 BC-8",
		summary:
			"outside src/evals and src/cli/eval_callers.ts no string literal names the evals/ data folder (checked on literal strings and template text; a computed path is not seen)",
		remedy: "read evaluation data only from the harness",
	},
	{
		id: "non-literal-load",
		invariant: "1; D-030 BC-2",
		summary:
			"under src/, every import(), require, import.meta.resolve and module load names a literal; createRequire and process.getBuiltinModule are refused",
		remedy: "write the specifier as a string literal so the graph can see it",
	},
	{
		id: "unresolved",
		invariant: "7; D-030 BC-6",
		summary:
			"every specifier resolves to a file, a Node built-in or an installed package",
		remedy: "fix the path or install the package",
	},
	{
		id: "unparseable",
		invariant: "7; D-030 BC-6",
		summary:
			"every source file, package.json, pnpm-lock.yaml and tsconfig.json can be read",
		remedy: "fix the syntax, or rewrite the construct the message names",
	},
	{
		id: "package-untrusted",
		invariant: "1, 5; D-030 BC-7",
		summary:
			"a bare specifier resolves to a package declared in package.json with a registry range, pinned in pnpm-lock.yaml to a registry tarball, not patched, installed at node_modules/<name> with the locked version",
		remedy:
			"declare the dependency and run pnpm install; a local or linked package goes under src/ instead",
	},
	{
		id: "src-file-type",
		invariant: "D-030 BC-3",
		summary:
			"every file under src/ is source the check reads (.ts .tsx .mts .cts .js .jsx .mjs .cjs), JSON, or SQL under src/db/migrations",
		remedy: "move other files out of src/, or teach the check the file type",
	},
	{
		id: "src-layout",
		invariant: "1; review RB-5, RB-6, RB-7",
		summary:
			"every folder under src/ is in the layout table, in its own letter case; no symlink, node_modules, package.json or tsconfig under src/",
		remedy:
			"add a new folder to the layout table in scripts/import_boundaries/rules.ts with its rules",
	},
	{
		id: "import-leaves-src",
		invariant: "1, 5",
		summary:
			"no file under src/ imports a project file outside src/ (code there is outside the layer rules)",
		remedy: "move the code under src/",
	},
	{
		id: "no-source",
		invariant: "7; D-030 BC-6",
		summary:
			"the project root exists and src/ holds source files (an empty or missing src/ is an error, not clean)",
		remedy:
			"run the check from the project root, or pass it as the first argument",
	},
];

export const ruleById = (id: string): Rule => {
	const rule = RULES.find((r) => r.id === id);
	if (rule === undefined) throw new Error(`no rule ${id}`);
	return rule;
};

// --- the layout of src/ -----------------------------------------------------------------

export const LAYOUT = {
	topFolders: [
		"adapters",
		"cli",
		"config",
		"db",
		"domain",
		"evals",
		"http",
		"owner",
		"receptionist",
		"services",
		"simulator",
		"tools",
	],
	topFiles: ["index.ts"],
	/** Folders whose sub-folders are fixed (their direct files are free). */
	subFolders: {
		http: ["admin", "brain", "shared"],
		tools: ["public", "owner"],
	} as Readonly<Record<string, readonly string[]>>,
	/** Never under src/: they change how the code around them is resolved or compiled. */
	forbiddenNames: [
		"node_modules",
		"package.json",
		".npmrc",
		".pnpmfile.cjs",
		"pnpm-workspace.yaml",
	],
	forbiddenPattern: /^tsconfig.*\.json$|^jsconfig.*\.json$/i,
	/** OS metadata the check ignores (it can hold no code). */
	ignoredNames: [".DS_Store"],
} as const;

export const SOURCE_EXTENSION = /\.(?:[mc]?ts|tsx|[mc]?js|jsx)$/i;
export const isAllowedData = (srcPath: string): boolean =>
	/\.json$/i.test(srcPath) ||
	(/\.sql$/i.test(srcPath) &&
		srcPath.toLowerCase().startsWith("db/migrations/"));

export const PUBLIC_FOLDERS = [
	"receptionist",
	"tools/public",
	"http/brain",
	"simulator",
];
/** A file here that imports a public folder directly is a public entrypoint (the brain server). */
export const ENTRY_FOLDER = "cli";
export const OWNER_FOLDERS = ["owner", "tools/owner", "services/owner"];
export const EVALS_FOLDER = "evals";
export const EVALS_CLI = "cli/eval_callers.ts";
/** The project-level data folder of the evaluation harness. */
export const EVALS_DATA = "evals";
/** Named, listed exceptions to evals-only-from-eval-cli (each reported in the review record). */
export const EVALS_IMPORT_EXCEPTIONS: ReadonlyArray<{
	readonly from: string;
	readonly to: string;
	readonly reason: string;
}> = [
	{
		from: "adapters/eval_models",
		to: "evals/ports.ts",
		reason:
			"the model adapters implement the evaluation ports (ports and adapters, like adapters/*/port.ts)",
	},
];

export const CODE_LOADING_BUILTINS = new Set([
	"vm",
	"worker_threads",
	"child_process",
	"module",
	"cluster",
	"inspector",
	"repl",
	"wasi",
]);
const DOMAIN_ALLOWED_PACKAGES = new Set(["zod", "libphonenumber-js", "yaml"]);
const VENDOR_PATTERNS: readonly RegExp[] = [
	/^@anthropic-ai\//,
	/^openai(\/|$)/,
	/^twilio(\/|$)/,
	/^telnyx(\/|$)/,
	/^livekit[^/]*(\/|$)/,
	/^@livekit\//,
	/^@deepgram\//,
	/^elevenlabs(\/|$)/,
	/^@elevenlabs\//,
	/^@cartesia\//,
	/^stripe(\/|$)/,
	/^@google\//,
	/^googleapis(\/|$)/,
];
const DB_PACKAGE_PATTERNS: readonly RegExp[] = [
	/^pg(\/|$)/,
	/^@electric-sql\/pglite(\/|$)/,
	/^drizzle-orm[^/]*(\/|$)/,
];

export const isUnder = (path: string, prefix: string): boolean =>
	path === prefix || path.startsWith(`${prefix}/`);
export const isOwnerPath = (srcPath: string): boolean =>
	OWNER_FOLDERS.some((f) => isUnder(srcPath, f));
export const isPublicPath = (srcPath: string): boolean =>
	PUBLIC_FOLDERS.some((f) => isUnder(srcPath, f));

/** What an import edge points at, as the direct rules see it. Paths are src-relative, lower case. */
export type EdgeTarget =
	| { readonly kind: "src"; readonly path: string }
	| { readonly kind: "outside" }
	| { readonly kind: "package"; readonly name: string }
	| { readonly kind: "builtin"; readonly name: string };

const isAdapterPort = (path: string): boolean =>
	isUnder(path, "adapters") && /(^|\/)port\.(?:d\.)?[mc]?ts$/.test(path);

/** The direct (one-edge) rules an import from `from` (src-relative, lower case) to `target` breaks. */
export function directRules(from: string, target: EdgeTarget): string[] {
	const broken: string[] = [];
	const local = target.kind === "src" || target.kind === "outside";
	const to = (...prefixes: string[]): boolean =>
		target.kind === "src" && prefixes.some((p) => isUnder(target.path, p));
	const port = target.kind === "src" && isAdapterPort(target.path);

	if (isUnder(from, "domain")) {
		const ok =
			target.kind === "src"
				? isUnder(target.path, "domain")
				: target.kind === "package" && DOMAIN_ALLOWED_PACKAGES.has(target.name);
		if (!ok) broken.push("domain-pure");
	}
	if (
		isUnder(from, "services") &&
		local &&
		!(to("domain", "db", "services", "config") || port)
	)
		broken.push("services-layer");
	if (
		isUnder(from, "tools") &&
		local &&
		!(to("services", "domain", "tools", "config") || port)
	)
		broken.push("tools-layer");
	if (
		isUnder(from, "http/admin") &&
		local &&
		!(to("services", "domain", "config", "http/admin") || port)
	)
		broken.push("http-admin-layer");
	if (
		isUnder(from, "http/brain") &&
		local &&
		!(
			to(
				"services",
				"domain",
				"config",
				"receptionist",
				"tools",
				"http/brain",
				"http/shared",
			) || port
		)
	)
		broken.push("http-brain-layer");
	if (isUnder(from, "http/shared") && local && !(to("http/shared") || port))
		broken.push("http-shared-layer");
	if (
		to("services/owner") &&
		!["services/owner", "owner", "tools/owner", "cli"].some((p) =>
			isUnder(from, p),
		)
	)
		broken.push("owner-services-only");
	if (
		to(EVALS_FOLDER) &&
		!isUnder(from, EVALS_FOLDER) &&
		from !== EVALS_CLI &&
		!EVALS_IMPORT_EXCEPTIONS.some(
			(e) =>
				isUnder(from, e.from) && target.kind === "src" && target.path === e.to,
		)
	)
		broken.push("evals-only-from-eval-cli");
	if (target.kind === "outside") broken.push("import-leaves-src");
	if (target.kind === "package") {
		if (
			!isUnder(from, "adapters") &&
			VENDOR_PATTERNS.some((p) => p.test(target.name))
		)
			broken.push("vendor-sdk-only-in-adapters");
		if (
			!(isUnder(from, "db") || isUnder(from, "services")) &&
			DB_PACKAGE_PATTERNS.some((p) => p.test(target.name))
		)
			broken.push("db-packages-only-in-db-and-services");
	}
	return broken;
}
