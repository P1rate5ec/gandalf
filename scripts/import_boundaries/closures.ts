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
	type PrintedScanException,
} from "./rules.js";
import type { Finding } from "./scan.js";
import { countWork } from "./work.js";

/**
 * public-no-kept-change-services (review T3-9): the module of the kept change services, which no
 * call may reach. Src-relative, lower case. Kept here, not in rules.ts, for that file's size.
 */
export const KEPT_CHANGE_SERVICES = "services/appointment_changes_kept.ts";

/** The remedy for a code-loading finding in a public folder, where no exception may be granted (BR3-3). */
const PUBLIC_FOLDER_REMEDY =
	"move it out of the public folder or rewrite it; no exception can be granted for a file in a public folder";

export interface ClosureOptions {
	readonly printedExceptions: readonly PrintedScanException[];
	/** The project is the repository the exception table was written for. */
	readonly ownRepository: boolean;
}

export function evaluateClosures(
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
	const isOwner = (node: GraphNode) => srcPaths(root, node).some(isOwnerPath);
	const isPublic = (node: GraphNode) => srcPaths(root, node).some(isPublicPath);
	const isAdmin = (node: GraphNode) =>
		srcPaths(root, node).some((p) => isUnder(p, "http/admin"));
	const isKept = (node: GraphNode) =>
		srcPaths(root, node).some((p) => p === KEPT_CHANGE_SERVICES);
	const remedyFor = (node: GraphNode) =>
		isPublic(node) ? { remedy: PUBLIC_FOLDER_REMEDY } : {};
	const successors = (node: GraphNode): GraphNode[] => [
		...new Set(node.edges.flatMap((e) => e.outcomes.flatMap(targetsOf))),
	];

	// The named exceptions to the printed scan: none may name a public folder (refused here).
	const exceptions: PrintedScanException[] = [];
	for (const e of options.printedExceptions) {
		const srcPath = e.file.replace(/^src\//, "").toLowerCase();
		if (!e.file.startsWith("src/") || isPublicPath(srcPath))
			report.add(
				"printed-scan-exception",
				e.file,
				`the exception for "${e.word}" may not name a file outside src/ or in a public folder; it is not applied`,
				{ specifier: e.word },
			);
		else exceptions.push(e);
	}
	const excepted = (node: GraphNode, f: Finding): boolean =>
		f.printed === true &&
		// Only where the lexer read the file itself; its own scan still refuses a real use.
		node.scan?.lexerRead === true &&
		exceptions.some((x) => x.file === shownOf(node) && x.word === f.construct);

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
			for (let n: GraphNode | null | undefined = node; n; n = parent.get(n)) {
				countWork("steps");
				chain.push(shownOf(n));
			}
			return chain.reverse();
		};
		for (let k = 0; k < order.length; k++) {
			const node = order[k] as GraphNode;
			const shown = shownOf(node);
			countWork("steps");
			for (const edge of node.edges) {
				for (const o of edge.outcomes) {
					countWork("steps");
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
								...remedyFor(node),
							},
						);
					// One finding: this edge reaches `target`, with the shortest chain to it.
					const reaches = (id: string, message: string, target: GraphNode) =>
						report.add(id, shown, message, {
							line: edge.ref.line,
							specifier: edge.ref.specifier,
							imported: shownOf(target),
							chain: [...chainTo(node), shownOf(target)],
						});
					for (const target of targetsOf(o)) {
						if (isOwner(target)) {
							reaches(
								rule,
								`${rule === "evals-no-owner" ? "the evaluation harness" : "public code"} reaches owner code`,
								target,
							);
						} else {
							if (
								codeLoading &&
								!isAdmin(node) &&
								isAdmin(target) &&
								!parent.has(target)
							)
								reaches(
									"public-no-admin",
									"public code reaches the inspection surface",
									target,
								);
							if (codeLoading && isKept(target))
								reaches(
									"public-no-kept-change-services",
									"public code reaches the kept appointment change services",
									target,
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
					if (f.kind === "code-loading" && !excepted(node, f))
						report.add(
							"public-no-code-loading",
							shown,
							f.note ??
								`${f.construct} can run code the import graph cannot see`,
							{
								line: f.line,
								specifier: f.construct,
								chain: chainTo(node),
								...remedyFor(node),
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
	// Each exception must still match what the printed scan finds in its file (before the readers'
	// findings are joined, so a lexer finding on the same line does not hide the match).
	const byShown = new Map(all.map((n) => [shownOf(n), n]));
	for (const e of exceptions) {
		const node = byShown.get(e.file);
		if (node === undefined) {
			if (options.ownRepository)
				report.add(
					"printed-scan-exception",
					e.file,
					`the exception for "${e.word}" is stale: the file is gone`,
					{ specifier: e.word },
				);
			continue;
		}
		const found =
			publicClosure.has(node) &&
			(node.scan?.printedWords ?? []).includes(e.word);
		if (!found)
			report.add(
				"printed-scan-exception",
				e.file,
				`the exception for "${e.word}" is stale: the printed scan no longer finds the word in this file in the public closure`,
				{ specifier: e.word },
			);
		else if (node.scan?.lexerRead !== true)
			report.add(
				"printed-scan-exception",
				e.file,
				`the exception for "${e.word}" was not applied: the file could not be read with certainty by the lexer (${node.scan?.lexerProblem ?? "it did not read"}), and an exception applies only where it did, so the printed scan's finding stands; the entry itself still matches its file`,
				{
					specifier: e.word,
					remedy:
						"rewrite the file so the lexer reads it with certainty, or move the word out of the public closure",
				},
			);
	}

	/**
	 * Invariant 1 itself (BR-5, BR2-3): no file's import closure holds both a public file and an
	 * owner file. It works on strongly connected components (files that import each other, a
	 * file that imports itself), so a cycle cannot hide where the two worlds meet. Owner files
	 * are exempt (as ruled, BR2-4): invariant 1 forbids the public world reaching owner code,
	 * not the reverse. Files inside the public closure are already reported by
	 * no-owner-from-public. Of the rest, a component is reported where the worlds first meet
	 * (no component it imports already holds both), once, at its first file, with that file's
	 * shortest chain to each world.
	 */
	function oneWorld(all: GraphNode[], inPublic: ReadonlySet<GraphNode>): void {
		const ordered = [...all].sort((a, b) => cmp(shownOf(a), shownOf(b)));
		const component = components(ordered);
		const members = new Map<number, GraphNode[]>();
		for (const node of ordered) {
			const c = component.get(node) as number;
			members.set(c, [...(members.get(c) ?? []), node]);
		}
		// Tarjan numbers components so every component a component imports has a smaller number.
		const imports = new Map<number, Set<number>>();
		for (const node of ordered) {
			const c = component.get(node) as number;
			const set = imports.get(c) ?? new Set<number>();
			for (const t of successors(node)) {
				const d = component.get(t) as number;
				if (d !== c) set.add(d);
			}
			imports.set(c, set);
		}
		const count = members.size;
		const toPublic: boolean[] = [];
		const toOwner: boolean[] = [];
		for (let c = 0; c < count; c++) {
			const own = members.get(c) ?? [];
			const next = [...(imports.get(c) ?? [])];
			toPublic[c] = own.some(isPublic) || next.some((d) => toPublic[d]);
			toOwner[c] = own.some(isOwner) || next.some((d) => toOwner[d]);
		}
		const both = (c: number) =>
			(toPublic[c] as boolean) &&
			(toOwner[c] as boolean) &&
			(members.get(c) ?? []).some((n) => !isOwner(n));
		const chain = (
			from: GraphNode,
			goal: (n: GraphNode) => boolean,
		): string[] => {
			const parent = new Map<GraphNode, GraphNode | null>([[from, null]]);
			const queue = [from];
			for (let k = 0; k < queue.length; k++) {
				const n = queue[k] as GraphNode;
				countWork("steps");
				if (goal(n)) {
					const out: string[] = [];
					for (let p: GraphNode | null | undefined = n; p; p = parent.get(p)) {
						countWork("steps");
						out.push(shownOf(p));
					}
					return out.reverse();
				}
				for (const t of successors(n))
					if (!parent.has(t)) {
						parent.set(t, n);
						queue.push(t);
					}
			}
			return [shownOf(from)];
		};
		for (let c = 0; c < count; c++) {
			const own = members.get(c) ?? [];
			if (!both(c) || own.some((n) => inPublic.has(n))) continue;
			if ([...(imports.get(c) ?? [])].some(both)) continue;
			const node = own.find((n) => !isOwner(n)) as GraphNode;
			const toPublicChain = chain(node, isPublic);
			const toOwnerChain = chain(node, isOwner);
			const cycle =
				own.length > 1
					? `; it imports, and is imported by, ${own
							.filter((n) => n !== node)
							.map(shownOf)
							.join(", ")}`
					: "";
			report.add(
				"one-world-per-closure",
				shownOf(node),
				`its import closure holds public code (${toPublicChain.join(" -> ")}) and owner code (${toOwnerChain.join(" -> ")})${cycle}`,
				{
					imported: toOwnerChain[toOwnerChain.length - 1] ?? "",
					chain: toOwnerChain,
				},
			);
		}
	}

	/** Tarjan's strongly connected components, iteratively (a long chain must not overflow). */
	function components(nodes: readonly GraphNode[]): Map<GraphNode, number> {
		const index = new Map<GraphNode, number>();
		const low = new Map<GraphNode, number>();
		const onStack = new Set<GraphNode>();
		const stack: GraphNode[] = [];
		const out = new Map<GraphNode, number>();
		let counter = 0;
		let next = 0;
		for (const start of nodes) {
			if (index.has(start)) continue;
			const work: Array<{ node: GraphNode; succ: GraphNode[]; i: number }> = [];
			const enter = (n: GraphNode) => {
				countWork("steps");
				index.set(n, counter);
				low.set(n, counter);
				counter++;
				stack.push(n);
				onStack.add(n);
				work.push({ node: n, succ: successors(n), i: 0 });
			};
			enter(start);
			while (work.length > 0) {
				const top = work[work.length - 1] as (typeof work)[number];
				if (top.i < top.succ.length) {
					const t = top.succ[top.i++] as GraphNode;
					countWork("steps");
					if (!index.has(t)) enter(t);
					else if (onStack.has(t))
						low.set(
							top.node,
							Math.min(low.get(top.node) as number, index.get(t) as number),
						);
					continue;
				}
				work.pop();
				const parent = work[work.length - 1];
				if (parent !== undefined)
					low.set(
						parent.node,
						Math.min(
							low.get(parent.node) as number,
							low.get(top.node) as number,
						),
					);
				if (low.get(top.node) === index.get(top.node)) {
					for (;;) {
						const n = stack.pop() as GraphNode;
						onStack.delete(n);
						out.set(n, next);
						if (n === top.node) break;
					}
					next++;
				}
			}
		}
		return out;
	}
}
