/** The check's entry: never throws; every problem is a violation (D-030, BC-6). */
import { lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { evaluate } from "./evaluate.js";
import { buildGraph } from "./graph.js";
import { listSrc } from "./listing.js";
import {
	kindOf,
	loadProject,
	realOf,
	resetFsCache,
	resetTrustCache,
	toPosix,
} from "./project.js";
import { Report, type Violation } from "./report.js";
import { resetManifestCache } from "./resolve.js";

/** Check every file under <projectRoot>/src and everything it reaches. Never throws. */
export function checkImportBoundaries(projectRoot: string): Violation[] {
	resetFsCache();
	resetTrustCache();
	resetManifestCache();
	const report = new Report();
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
	const listing = listSrc(root, report);
	if (listing.sourceCount === 0) {
		report.add(
			"no-source",
			"src",
			"src/ holds no source file: nothing was checked",
		);
		return report.list();
	}
	const nodes = buildGraph(cfg, listing, report);
	evaluate(cfg, nodes, report);
	return report.list();
}
