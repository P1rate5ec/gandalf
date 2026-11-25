/**
 * The rules over the finished graph (D-030, BC-8, BC-10; review BR-2, BR-3): the direct rules
 * per edge, the per-file findings, then the closure rules (closures.ts).
 */
import { isBuiltin } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type ClosureOptions, evaluateClosures } from "./closures.js";
import { directRules, type EdgeTarget } from "./direct.js";
import { displayNode, type GraphNode, srcPaths } from "./graph.js";
import { isInside, type ProjectConfig } from "./project.js";
import { cmp, type Report } from "./report.js";
import type { Outcome } from "./resolve.js";
import {
	EVALS_CLIS,
	EVALS_DATA,
	EVALS_FOLDER,
	isUnder,
	ruleById,
} from "./rules.js";

/** The package name of a bare specifier, or undefined for paths, URLs, #imports and built-ins. */
function bareName(spec: string): string | undefined {
	if (/^(?:[./#]|[a-z][a-z\d+.-]*:)/i.test(spec) || isBuiltin(spec))
		return undefined;
	const parts = spec.split("/");
	return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

const inNodeModules = (path: string): boolean =>
	path.split(/[\\/]/).includes("node_modules");

export function evaluate(
	cfg: ProjectConfig,
	nodes: Map<string, GraphNode>,
	report: Report,
	options: ClosureOptions,
): void {
	const root = cfg.root;
	const nodeOf = (real: string) => nodes.get(real) as GraphNode;
	const shownOf = (node: GraphNode) => displayNode(root, node);
	const targetsOf = (o: Outcome): GraphNode[] =>
		o.kind === "file"
			? [nodeOf(o.at.real)]
			: o.kind === "untrusted"
				? o.files.map((f) => nodeOf(f.real))
				: [];

	const ordered = [...nodes.values()].sort((a, b) =>
		cmp(shownOf(a), shownOf(b)),
	);
	for (const node of ordered) {
		if (node.scan === undefined) continue;
		const shown = shownOf(node);
		const fromPaths = srcPaths(root, node);
		const projectFile = !inNodeModules(node.real);
		for (const edge of node.edges) {
			const at = { line: edge.ref.line, specifier: edge.ref.specifier };
			const good = edge.outcomes.filter((o) => o.kind !== "problem");
			if (good.length === 0) {
				const reasons = edge.outcomes
					.map((o) => (o.kind === "problem" ? o.reason : ""))
					.join("; ");
				report.add(
					"unresolved",
					shown,
					`cannot be resolved (${reasons}); an import the check cannot follow could load anything`,
					at,
				);
				// A bare name still names its package: the package rules apply unresolved too.
				const name = bareName(edge.ref.specifier);
				if (name !== undefined)
					for (const from of fromPaths)
						for (const rule of directRules(from, { kind: "package", name }))
							report.add(rule, shown, ruleById(rule).summary, {
								...at,
								imported: name,
							});
				continue;
			}
			for (const o of good) {
				if (o.kind === "untrusted" && projectFile)
					report.add(
						"package-untrusted",
						shown,
						`${o.name} is not a trusted package: ${o.reason}`,
						{ ...at, imported: o.name },
					);
				// A type-only import is erased at run time: from a development dependency it loads
				// nothing (BR2-7), and an @types package names no code (BR-2, BR-3).
				const erased = edge.ref.typeOnly || edge.ref.form === "reference-types";
				const typesOnly =
					(o.kind === "package" || o.kind === "untrusted") &&
					o.name.startsWith("@types/") &&
					erased;
				const devPackage = o.kind === "package" && o.dev;
				const dev = devPackage && !erased;
				if (dev && fromPaths.length > 0)
					report.add(
						"dev-dependency-in-src",
						shown,
						`${o.name} is declared only in devDependencies`,
						{ ...at, imported: o.name },
					);
				for (const from of fromPaths) {
					for (const [view, imported] of viewsOf(o)) {
						for (const rule of directRules(from, view)) {
							if (rule === "package-not-allowed" && (devPackage || typesOnly))
								continue;
							report.add(rule, shown, `${ruleById(rule).summary}`, {
								...at,
								imported,
							});
						}
					}
				}
			}
		}
		if (projectFile) {
			for (const f of node.scan.findings)
				if (f.kind === "non-literal-load")
					report.add(
						"non-literal-load",
						shown,
						`${f.construct} loads a module the graph cannot see`,
						{ line: f.line, specifier: f.construct },
					);
		}
		if (
			fromPaths.length > 0 &&
			!fromPaths.some((p) => isUnder(p, EVALS_FOLDER) || EVALS_CLIS.includes(p))
		) {
			for (const s of node.scan.strings)
				if (namesEvalsData(root, node, s.value, s.template, s.callee))
					report.add(
						"evals-data-only-in-evals",
						shown,
						"a string names the evals/ data folder",
						{
							line: s.line,
							specifier:
								s.value.length > 80 ? `${s.value.slice(0, 77)}...` : s.value,
						},
					);
		}
	}

	function viewsOf(o: Outcome): Array<[EdgeTarget, string]> {
		if (o.kind === "builtin")
			return [[{ kind: "builtin", name: o.name }, o.name]];
		if (o.kind === "package")
			return [[{ kind: "package", name: o.name }, o.name]];
		const views: Array<[EdgeTarget, string]> = [];
		if (o.kind === "untrusted")
			views.push([{ kind: "package", name: o.name }, o.name]);
		for (const target of targetsOf(o)) {
			const paths = srcPaths(root, target);
			if (paths.length > 0)
				for (const path of paths)
					views.push([{ kind: "src", path }, shownOf(target)]);
			else if (o.kind === "file")
				views.push([{ kind: "outside" }, shownOf(target)]);
		}
		return views;
	}

	evaluateClosures(cfg, nodes, report, options);
}

/** Calls whose bare-name argument is a path segment (`join(root, "evals")`). */
const PATH_CALLEES = new Set([
	"join",
	"resolve",
	"URL",
	"readFileSync",
	"readFile",
	"readdirSync",
	"readdir",
	"opendirSync",
	"opendir",
	"existsSync",
	"statSync",
	"stat",
	"createReadStream",
	"glob",
	"globSync",
]);

/**
 * Whether a string literal names the project's evals/ data folder (BC-8). A bare name with no
 * separator ("evals", for example a tag) names the folder only as a path argument (BR-8).
 */
function namesEvalsData(
	root: string,
	node: GraphNode,
	value: string,
	template: boolean,
	callee: string | undefined,
): boolean {
	if (value === "" || value.length > 4096) return false;
	const bare = !/[\\/]/.test(value) && !/^file:/i.test(value);
	if (bare && !(callee !== undefined && PATH_CALLEES.has(callee))) return false;
	const data = join(root, EVALS_DATA);
	if (template) return /(^|[\\/])evals([\\/]|$)/.test(value);
	const candidates: string[] = [];
	if (/^file:/i.test(value)) {
		try {
			candidates.push(fileURLToPath(value));
		} catch {
			return false;
		}
	} else {
		candidates.push(resolve(root, value));
		for (const alias of node.aliases)
			candidates.push(resolve(dirname(alias), value));
	}
	return candidates.some(
		(c) => isInside(c, data) && basename(data) === EVALS_DATA,
	);
}
