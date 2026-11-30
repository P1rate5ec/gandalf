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
			"src/domain imports only src/domain and zod, libphonenumber-js and yaml: no adapters, services, http, cli, db, Node built-ins (fs, net, http, child_process) or vendor SDK; named exception: node:crypto in src/domain/owner_agent/approval_signature.ts (DOMAIN_BUILTIN_EXCEPTIONS)",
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
		id: "http-phone-layer",
		invariant: "1; the test phone (2026-11-24)",
		summary:
			"src/http/phone (the test phone of pnpm testdrive) reaches only services, domain, config, adapter ports and itself: it is a client of the brain over HTTP and imports no public or owner code",
		remedy:
			"call the brain's HTTP API, or wire the dependency in src/cli/phone_server.ts and pass it in",
	},
	{
		id: "http-carrier-layer",
		invariant: "1, 5; the carrier server (2026-11-24)",
		summary:
			"src/http/carrier (the phone line and text transport of pnpm carrier) reaches only services, domain, config, http/shared, adapter ports and itself: it is a client of the brain over HTTP and imports no public or owner code, and no vendor adapter",
		remedy:
			"call the brain's HTTP API, or wire the dependency in src/cli/carrier_server.ts and pass it in",
	},
	{
		id: "http-site-layer",
		invariant: "1; the public website (2026-11-24)",
		summary:
			"src/http/site (the public website) reaches only services, domain, config, http/shared, adapter ports and itself: it talks to the brain over HTTP and imports no receptionist, tool, inspection or owner code",
		remedy:
			"go through a service or the brain's HTTP API, or wire the dependency in src/cli/site_server.ts and pass it in",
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
		id: "package-not-allowed",
		invariant: "5; review BR-3",
		summary:
			"a file under src/ imports only the packages its folder's row of PACKAGE_ALLOW_LIST names (derived from what each folder imported on 2026-11-16)",
		remedy:
			"put the call behind an adapter, or add the package to the folder's row in scripts/import_boundaries/rules.ts as a reviewed change",
	},
	{
		id: "dev-dependency-in-src",
		invariant: "1, 5; review BR-2",
		summary:
			"src/ imports no development dependency (only a type-only import of an @types package)",
		remedy:
			"development tools do not run in production; move the import out of src/ or make it a dependency through a reviewed change",
	},
	{
		id: "no-owner-from-public",
		invariant: "1; D-030 BC-4",
		summary:
			"no file reachable from a public root (receptionist, tools/public, http/brain, http/site, simulator, or a cli file that imports one of them) reaches owner code (owner, tools/owner, services/owner) through any chain of imports",
		remedy: "break the chain: owner code is wired only by an owner entrypoint",
	},
	{
		id: "one-world-per-closure",
		invariant: "1; review BR-5",
		summary:
			"no file's import closure holds both a file in a public folder (receptionist, tools/public, http/brain, http/site, simulator) and a file in an owner folder (owner, tools/owner, services/owner)",
		remedy:
			"the public and owner entrypoints are separate commands: wire each world in its own entrypoint",
	},
	{
		id: "public-no-admin",
		invariant: "1; review BR-12",
		summary:
			"no file reachable from a public root reaches src/http/admin (the inspection surface)",
		remedy: "the inspection UI is wired only by its own entrypoint",
	},
	{
		id: "public-no-code-loading",
		invariant: "1; D-030 BC-5",
		summary:
			"inside the public closure, no vm, worker_threads, child_process, module, cluster, inspector, repl, wasi or node:test, and no eval, Function, .constructor or process.dlopen: each can load code the import graph cannot see",
		remedy:
			"do it outside the public closure (a cli command), or ask for a reviewed exception in the rule table",
	},
	{
		id: "printed-scan-exception",
		invariant: "1; the rulings on the printed-output scan (2026-11-16)",
		summary:
			"each named exception to the printed-output scan (PRINTED_SCAN_EXCEPTIONS) still matches a hit in its file, and none names a public folder (receptionist, tools/public, http/brain, http/site, simulator)",
		remedy:
			"remove the stale entry from PRINTED_SCAN_EXCEPTIONS in scripts/import_boundaries/rules.ts; a public file's words are moved or rewritten instead",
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
			"only the eval commands src/cli/eval_callers.ts, src/cli/practice.ts and src/cli/judge_validation.ts (and src/evals itself) import src/evals; named exception: src/adapters/eval_models may import the ports file src/evals/ports.ts it implements",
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
		id: "voice-loop-isolated",
		invariant: "1, 5; the voice lane (2026-11-21)",
		summary:
			"src/voice_loop (the transport client, robot caller and latency harness) imports no project file outside src/voice_loop, and only src/voice_loop itself and src/cli/voice_loop.ts import it: the harness reaches the brain over HTTP as a transport does, and no product code depends on a measuring tool",
		remedy:
			"keep the harness on the wire contract (its own copy in src/voice_loop/wire.ts); product code that needs something from it should own that code instead",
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
			"every source file (up to 2 MB), package.json, pnpm-lock.yaml and tsconfig.json can be read; a source file esbuild cannot parse is refused",
		remedy: "fix the syntax, or rewrite the construct the message names",
	},
	{
		id: "uninspectable",
		invariant: "7; review BR-9",
		summary:
			"every folder under src/ can be searched and every entry in it is a file, a folder or a symlink to one",
		remedy:
			"give the folder its normal permissions, and move pipes, sockets and devices out of src/",
	},
	{
		id: "reader-unavailable",
		invariant: "7; the ruling on the reader (review BR-1)",
		summary:
			"the parser that reads imports, the esbuild that node_modules/tsx depends on, loads, lies inside node_modules and is the version pnpm-lock.yaml pins for the installed tsx",
		remedy:
			"run pnpm install so node_modules matches pnpm-lock.yaml; the check does not run without its parser",
	},
	{
		id: "package-untrusted",
		invariant: "1, 5; D-030 BC-7",
		summary:
			"a bare specifier resolves to a package declared in package.json with a registry range, pinned in pnpm-lock.yaml to a registry tarball, not patched, installed at node_modules/<name> with the locked version; no link: or file: dependency and no node_modules link points into the project",
		remedy:
			"declare the dependency and run pnpm install; a local or linked package goes under src/ instead",
	},
	{
		id: "src-file-type",
		invariant: "D-030 BC-3",
		summary:
			"every file under src/ is source the check reads (.ts .tsx .mts .cts .js .jsx .mjs .cjs, of which only .ts is allowed there: src-layout), JSON, or SQL under src/db/migrations",
		remedy: "move other files out of src/, or teach the check the file type",
	},
	{
		id: "src-layout",
		invariant: "1; review RB-5, RB-6, RB-7, BR3-1",
		summary:
			"the project is TypeScript modules only: the only source extension under src/ is .ts (.d.ts included), so a .cjs, .cts, .mjs, .mts, .js, .jsx or .tsx file there is refused; every folder under src/ named in the layout table (the top level, http/ and tools/) is one of its entries, in its own letter case; no symlink, and no node_modules, package.json, .npmrc, .pnpmfile.cjs, pnpm-workspace.yaml or tsconfig in any letter case, anywhere under src/",
		remedy:
			"rename a source file to .ts (TypeScript in ES module syntax); add a new folder to the layout table in scripts/import_boundaries/rules.ts with its rules",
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
		// Added 2026-11-29 (C2): pure context-engineering measures (cache hit rate); imports nothing.
		"context",
		"db",
		"domain",
		"evals",
		"http",
		"owner",
		"receptionist",
		"services",
		"simulator",
		"tools",
		"voice_loop",
	],
	topFiles: ["index.ts"],
	/** Folders whose sub-folders are fixed (their direct files are free). */
	subFolders: {
		http: ["admin", "brain", "carrier", "phone", "shared", "site"],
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

/** The extensions the check reads (any letter case). */
export const SOURCE_EXTENSION = /\.(?:[mc]?ts|tsx|[mc]?js|jsx)$/i;
/** The only source extension allowed under src/ (review BR3-1): TypeScript modules, `.d.ts` included. */
export const TYPESCRIPT_MODULE = /\.ts$/;
export const isAllowedData = (srcPath: string): boolean =>
	/\.json$/i.test(srcPath) ||
	(/\.sql$/i.test(srcPath) &&
		srcPath.toLowerCase().startsWith("db/migrations/"));

export const PUBLIC_FOLDERS = [
	"receptionist",
	"tools/public",
	"http/brain",
	// Added 2026-11-24: the public website.
	"http/site",
	"simulator",
];
/** A file here that imports a public folder directly is a public entrypoint (the brain server). */
export const ENTRY_FOLDER = "cli";
export const OWNER_FOLDERS = [
	"owner",
	"tools/owner",
	"services/owner",
	// The resale desk: cost, buying limits and what was bought from whom (lane resale).
	"services/resale",
	"adapters/photo_store",
	"adapters/stock_describer",
	// The owner's briefing, proposals and harvest: inspection pages may read them, public code not.
	"services/owner_day",
	// The owner agent's drivers: files, commands, browser, skills.
	"adapters/computer",
	"adapters/skills",
	// The owner's practice calls, started as a child process.
	"adapters/practice",
	// Job photos are served only behind the inspection login.
	"adapters/photos",
	"services/office",
];
export const EVALS_FOLDER = "evals";
/**
 * The commands that run the harness: the evaluation, the owner's practice calls, and the
 * keyless check of binary judges against human labels.
 */
export const EVALS_CLIS: readonly string[] = [
	"cli/eval_callers.ts",
	"cli/practice.ts",
	"cli/judge_validation.ts",
];
/**
 * The voice harness (voice-loop-isolated): a client of the brain API, so it is neither a
 * public folder nor an owner folder, and it shares no code with either.
 */
export const VOICE_LOOP_FOLDER = "voice_loop";
/** The one file outside src/voice_loop that may import it: `pnpm voice:loop`. */
export const VOICE_LOOP_CLI = "cli/voice_loop.ts";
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

/**
 * Named exceptions to the printed-output scan (ruled 2026-11-16): for this file and this word the
 * scan of esbuild's printed output is not applied, provided the lexer read the file itself; if it
 * could not, the exception does not apply and the finding stands. The lexer's own token scan
 * still runs and still refuses a real use of the word. An entry that no longer matches a hit is
 * stale and fails the check; an entry may never name a file in a public folder.
 */
export interface PrintedScanException {
	readonly file: string;
	readonly word: string;
	readonly reason: string;
}
export const PRINTED_SCAN_EXCEPTIONS: readonly PrintedScanException[] = [
	{
		file: "src/cli/eval_live.ts",
		word: "eval",
		reason: "the command's own name in its messages",
	},
];

// The package tables are in rules_packages.ts (split out 2026-11-21, no change of behaviour) and
// re-exported here so that importers are unaffected.
export {
	CODE_LOADING_BUILTINS,
	DB_PACKAGE_PATTERNS,
	DOMAIN_ALLOWED_PACKAGES,
	DOMAIN_BUILTIN_EXCEPTIONS,
	PACKAGE_ALLOW_LIST,
	VENDOR_PATTERNS,
} from "./rules_packages.js";

export const isUnder = (path: string, prefix: string): boolean =>
	path === prefix || path.startsWith(`${prefix}/`);
export const isOwnerPath = (srcPath: string): boolean =>
	OWNER_FOLDERS.some((f) => isUnder(srcPath, f));
export const isPublicPath = (srcPath: string): boolean =>
	PUBLIC_FOLDERS.some((f) => isUnder(srcPath, f));
