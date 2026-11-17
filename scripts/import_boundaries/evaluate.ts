/**
 * The rules over the finished graph (D-030, BC-4, BC-5, BC-8, BC-10): the direct rules per
 * edge, the per-file findings, and the closure rules by one breadth-first walk from all roots
 * at once, so each finding carries the shortest chain and the walk is linear in the graph.
 */
import { isBuiltin } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { displayNode, type GraphNode, srcPaths } from "./graph.js";
import { isInside, type ProjectConfig } from "./project.js";
import { cmp, type Report } from "./report.js";
import type { Outcome } from "./resolve.js";
import {
	CODE_LOADING_BUILTINS,
	directRules,
	type EdgeTarget,
	ENTRY_FOLDER,
	EVALS_CLI,
	EVALS_DATA,
	EVALS_FOLDER,
	isOwnerPath,
	isPublicPath,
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
	const isOwner = (node: GraphNode) => srcPaths(root, node).some(isOwnerPath);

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
				for (const from of fromPaths) {
					for (const [view, imported] of viewsOf(o)) {
						for (const rule of directRules(from, view))
							report.add(rule, shown, `${ruleById(rule).summary}`, {
								...at,
								imported,
							});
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
			!fromPaths.some((p) => isUnder(p, EVALS_FOLDER) || p === EVALS_CLI)
		) {
			for (const s of node.scan.strings)
				if (namesEvalsData(root, node, s.value, s.template))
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

	// The closure rules: one walk from all roots at once, shortest chains, owner code not entered.
	const closure = (
		roots: GraphNode[],
		rule: "no-owner-from-public" | "evals-no-owner",
		codeLoading: boolean,
	): void => {
		const parent = new Map<GraphNode, GraphNode | null>();
		const order: GraphNode[] = [];
		for (const r of roots.sort((a, b) => cmp(shownOf(a), shownOf(b)))) {
			if (parent.has(r) || isOwner(r)) continue;
			parent.set(r, null);
			order.push(r);
		}
		const chainTo = (node: GraphNode): string[] => {
			const chain: string[] = [];
			for (let n: GraphNode | null | undefined = node; n; n = parent.get(n))
				chain.unshift(shownOf(n));
			return chain;
		};
		for (let k = 0; k < order.length; k++) {
			const node = order[k] as GraphNode;
			const shown = shownOf(node);
			for (const edge of node.edges) {
				for (const o of edge.outcomes) {
					if (
						codeLoading &&
						o.kind === "builtin" &&
						CODE_LOADING_BUILTINS.has(o.name.slice(5).split("/")[0] as string)
					)
						report.add(
							"public-no-code-loading",
							shown,
							`${o.name} can load code the import graph cannot see`,
							{
								line: edge.ref.line,
								specifier: edge.ref.specifier,
								imported: o.name,
								chain: chainTo(node),
							},
						);
					for (const target of targetsOf(o)) {
						if (isOwner(target)) {
							report.add(
								rule,
								shown,
								`${rule === "evals-no-owner" ? "the evaluation harness" : "public code"} reaches owner code`,
								{
									line: edge.ref.line,
									specifier: edge.ref.specifier,
									imported: shownOf(target),
									chain: [...chainTo(node), shownOf(target)],
								},
							);
						} else if (!parent.has(target)) {
							parent.set(target, node);
							order.push(target);
						}
					}
				}
			}
			if (codeLoading)
				for (const f of node.scan?.findings ?? [])
					if (f.kind === "code-loading")
						report.add(
							"public-no-code-loading",
							shown,
							`${f.construct} can run code the import graph cannot see`,
							{
								line: f.line,
								specifier: f.construct,
								chain: chainTo(node),
							},
						);
		}
	};

	const all = [...nodes.values()];
	const publicRoots = all.filter((node) => {
		const paths = srcPaths(root, node);
		if (paths.some(isPublicPath)) return true;
		return (
			paths.some((p) => isUnder(p, ENTRY_FOLDER)) &&
			node.edges.some((e) =>
				e.outcomes.some((o) =>
					targetsOf(o).some((t) => srcPaths(root, t).some(isPublicPath)),
				),
			)
		);
	});
	closure(publicRoots, "no-owner-from-public", true);
	closure(
		all.filter((node) =>
			srcPaths(root, node).some((p) => isUnder(p, EVALS_FOLDER)),
		),
		"evals-no-owner",
		false,
	);
}

/** Whether a string literal names the project's evals/ data folder (BC-8). */
function namesEvalsData(
	root: string,
	node: GraphNode,
	value: string,
	template: boolean,
): boolean {
	if (value === "" || value.length > 4096) return false;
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
