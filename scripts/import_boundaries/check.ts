/** The check's entry: never throws; every problem is a violation (D-030, BC-6). */
import { lstatSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadReader } from "./esbuild_reader.js";
import { evaluate } from "./evaluate.js";
import { buildGraph } from "./graph.js";
import { listSrc } from "./listing.js";
import {
	kindOf,
	linksIntoProject,
	loadProject,
	realOf,
	resetFsCache,
	resetTrustCache,
	toPosix,
} from "./project.js";
import { Report, type Violation } from "./report.js";
import { resetManifestCache } from "./resolve.js";
import { PRINTED_SCAN_EXCEPTIONS, type PrintedScanException } from "./rules.js";

/** This checker's own repository: where `tsx` and its esbuild are installed. */
export const CHECKER_ROOT = resolve(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"..",
);

export interface CheckOptions {
	/** Where node_modules/tsx and pnpm-lock.yaml are read for the parser (default CHECKER_ROOT). */
	readonly toolchainRoot?: string;
	/** For tests only: read with one reader alone (both read by default). */
	readonly readers?: { readonly esbuild?: boolean; readonly lexer?: boolean };
	/** For tests only: the named exceptions to the printed scan (default the rule table's). */
	readonly printedExceptions?: readonly PrintedScanException[];
}

/** This checker's own package name: the repository PRINTED_SCAN_EXCEPTIONS describes. */
function checkerPackageName(): string | undefined {
	try {
		const name: unknown = JSON.parse(
			readFileSync(join(CHECKER_ROOT, "package.json"), "utf8"),
		).name;
		return typeof name === "string" ? name : undefined;
	} catch {
		return undefined;
	}
}

/** Check every file under <projectRoot>/src and everything it reaches. Never throws. */
export function checkImportBoundaries(
	projectRoot: string,
	options: CheckOptions = {},
): Violation[] {
	resetFsCache();
	resetTrustCache();
	resetManifestCache();
	const report = new Report();
	const useEsbuild = options.readers?.esbuild !== false;
	const useLexer = options.readers?.lexer !== false;
	if (!useEsbuild && !useLexer)
		throw new Error("checkImportBoundaries: at least one reader must read");
	let esbuild: ReturnType<typeof loadReader> | undefined;
	if (useEsbuild) {
		const toolchain = resolve(options.toolchainRoot ?? CHECKER_ROOT);
		esbuild = loadReader(toolchain);
		if (!esbuild.ok) {
			report.add(
				"reader-unavailable",
				toPosix(join(toolchain, "node_modules", "tsx")),
				`the check reads imports with the esbuild that tsx runs this code with, and it cannot start: ${esbuild.problem}`,
			);
			return report.list();
		}
	}
	const given = resolve(projectRoot);
	if (kindOf(given) !== "dir") {
		report.add("no-source", toPosix(given), "the project root does not exist");
		return report.list();
	}
	const root = realOf(given);
	if (kindOf(join(root, "src")) !== "dir") {
		report.add(
			"no-source",
			"src",
			"there is no src/ folder: nothing was checked",
		);
		return report.list();
	}
	if (lstatSync(join(root, "src")).isSymbolicLink())
		report.add(
			"src-layout",
			"src",
			"src/ itself is a symlink: the code lives elsewhere",
		);
	const cfg = loadProject(root);
	for (const problem of cfg.problems)
		report.add("unparseable", problem.file, problem.message);
	for (const problem of linksIntoProject(cfg))
		report.add("package-untrusted", problem.file, problem.message);
	const listing = listSrc(root, report);
	if (listing.sourceCount === 0) {
		report.add(
			"no-source",
			"src",
			"src/ holds no source file: nothing was checked",
		);
		return report.list();
	}
	const nodes = buildGraph(cfg, listing, report, {
		esbuild: esbuild?.ok === true ? esbuild.reader : undefined,
		lexer: useLexer,
	});
	const own = checkerPackageName();
	evaluate(cfg, nodes, report, {
		printedExceptions: options.printedExceptions ?? PRINTED_SCAN_EXCEPTIONS,
		// A missing excepted file is stale only in the repository the table was written for.
		ownRepository: own !== undefined && cfg.manifest?.name === own,
	});
	return report.list();
}
