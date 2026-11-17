/**
 * The closure rules (D-030, BC-4, BC-5, BC-8; review BR-5, BR-12): what a file reaches through
 * any chain of imports. Each walk starts from all its roots at once (breadth first), so a
 * finding carries the shortest chain and the walk is linear in the graph.
 */
import { displayNode, type GraphNode, srcPaths } from "./graph.js";
import type { ProjectConfig } from "./project.js";
import { cmp, type Report } from "./report.js";
import type { Outcome } from "./resolve.js";
import {
	CODE_LOADING_BUILTINS,
	ENTRY_FOLDER,
	EVALS_FOLDER,
	isOwnerPath,
	isPublicPath,
	isUnder,
} from "./rules.js";

export function evaluateClosures(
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
	const isPublic = (node: GraphNode) => srcPaths(root, node).some(isPublicPath);
	const isAdmin = (node: GraphNode) =>
		srcPaths(root, node).some((p) => isUnder(p, "http/admin"));
	const successors = (node: GraphNode): GraphNode[] => [
		...new Set(node.edges.flatMap((e) => e.outcomes.flatMap(targetsOf))),
	];

	// The closure rules: one walk from all roots at once, shortest chains, owner code not entered.
	const closure = (
		roots: GraphNode[],
		rule: "no-owner-from-public" | "evals-no-owner",
		codeLoading: boolean,
	): Set<GraphNode> => {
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
						} else {
							if (
								codeLoading &&
								!isAdmin(node) &&
								isAdmin(target) &&
								!parent.has(target)
							)
								report.add(
									"public-no-admin",
									shown,
									"public code reaches the inspection surface",
									{
										line: edge.ref.line,
										specifier: edge.ref.specifier,
										imported: shownOf(target),
										chain: [...chainTo(node), shownOf(target)],
									},
								);
							if (!parent.has(target)) {
								parent.set(target, node);
								order.push(target);
							}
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
		return new Set(parent.keys());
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
	const publicClosure = closure(publicRoots, "no-owner-from-public", true);
	closure(
		all.filter((node) =>
			srcPaths(root, node).some((p) => isUnder(p, EVALS_FOLDER)),
		),
		"evals-no-owner",
		false,
	);
	oneWorld(all, publicClosure);

	/**
	 * Invariant 1 itself (BR-5): no file's import closure holds both a public file and an owner
	 * file. Files inside the public closure are already reported by no-owner-from-public. Of
	 * the rest, only the files where the two worlds first meet are reported (none of their
	 * imports already holds both), each with its shortest chain to each world.
	 */
	function oneWorld(all: GraphNode[], inPublic: ReadonlySet<GraphNode>): void {
		const importers = new Map<GraphNode, GraphNode[]>();
		for (const node of all)
			for (const t of successors(node)) {
				const list = importers.get(t) ?? [];
				list.push(node);
				importers.set(t, list);
			}
		const reaching = (seeds: GraphNode[]): Set<GraphNode> => {
			const seen = new Set(seeds);
			const queue = [...seeds];
			for (let k = 0; k < queue.length; k++)
				for (const i of importers.get(queue[k] as GraphNode) ?? [])
					if (!seen.has(i)) {
						seen.add(i);
						queue.push(i);
					}
			return seen;
		};
		const toPublic = reaching(all.filter(isPublic));
		const toOwner = reaching(all.filter(isOwner));
		// Where the two worlds meet; files in the public closure are no-owner-from-public's.
		const both = (n: GraphNode) =>
			toPublic.has(n) && toOwner.has(n) && !isOwner(n);
		const chain = (
			from: GraphNode,
			goal: (n: GraphNode) => boolean,
		): string[] => {
			const parent = new Map<GraphNode, GraphNode | null>([[from, null]]);
			const queue = [from];
			for (let k = 0; k < queue.length; k++) {
				const n = queue[k] as GraphNode;
				if (goal(n)) {
					const out: string[] = [];
					for (let p: GraphNode | null | undefined = n; p; p = parent.get(p))
						out.unshift(shownOf(p));
					return out;
				}
				for (const t of successors(n))
					if (!parent.has(t)) {
						parent.set(t, n);
						queue.push(t);
					}
			}
			return [shownOf(from)];
		};
		for (const node of all) {
			if (!both(node) || inPublic.has(node) || successors(node).some(both))
				continue;
			const toPublicChain = chain(node, isPublic);
			const toOwnerChain = chain(node, isOwner);
			report.add(
				"one-world-per-closure",
				shownOf(node),
				`its import closure holds public code (${toPublicChain.join(" -> ")}) and owner code (${toOwnerChain.join(" -> ")})`,
				{
					imported: toOwnerChain[toOwnerChain.length - 1] ?? "",
					chain: toOwnerChain,
				},
			);
		}
	}
}
