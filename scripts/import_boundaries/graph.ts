/**
 * The import graph (D-030, BC-1, BC-4, BC-6): every listed file is a node; every source file is
 * scanned and every reference resolved; every file it reaches (inside or outside src/,
 * including the files of untrusted packages) becomes a node and is scanned in turn. A node is
 * keyed by its real path and remembers every path it was reached under (its aliases), so a
 * symlinked file is classified by both and resolves its imports from both folders.
 */
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { Listing } from "./listing.js";
import { display, isInside, type ProjectConfig, toPosix } from "./project.js";
import type { Report } from "./report.js";
import { type Located, type Outcome, Resolver } from "./resolve.js";
import { SOURCE_EXTENSION } from "./rules.js";
import {
	type ModuleRef,
	ScanError,
	type SourceScan,
	scanSource,
} from "./scan.js";

export interface Edge {
	readonly ref: ModuleRef;
	readonly outcomes: readonly Outcome[];
}

export interface GraphNode {
	readonly real: string;
	readonly aliases: Set<string>;
	readonly source: boolean;
	resolvedAliases: number;
	scan: SourceScan | undefined;
	readonly edges: Edge[];
}

const decoder = new TextDecoder("utf-8", { fatal: true });

export function buildGraph(
	cfg: ProjectConfig,
	listing: Listing,
	report: Report,
): Map<string, GraphNode> {
	const root = cfg.root;
	const resolver = new Resolver(cfg);
	const nodes = new Map<string, GraphNode>();
	const queue: GraphNode[] = [];
	const touch = (at: Located): void => {
		let node = nodes.get(at.real);
		if (node === undefined) {
			node = {
				real: at.real,
				aliases: new Set([at.real]),
				source:
					SOURCE_EXTENSION.test(at.real) || SOURCE_EXTENSION.test(at.listed),
				resolvedAliases: 0,
				scan: undefined,
				edges: [],
			};
			nodes.set(at.real, node);
		}
		node.aliases.add(at.listed);
		// A new alias is a new folder its relative imports may resolve from: (re)resolve it.
		if (node.source && node.aliases.size > node.resolvedAliases)
			queue.push(node);
	};
	for (const file of listing.files) touch(file);
	for (let k = 0; k < queue.length; k++) {
		const node = queue[k] as GraphNode;
		if (node.resolvedAliases >= node.aliases.size) continue;
		const shown = displayNode(root, node);
		if (node.resolvedAliases === 0) {
			try {
				const bytes = readFileSync(node.real);
				const text = decoder.decode(bytes);
				if (text.includes("\u0000"))
					throw new ScanError(1, "a NUL byte: this is not a text source file");
				node.scan = scanSource(text, { jsx: /\.[jt]sx$/i.test(node.real) });
			} catch (error) {
				const line = error instanceof ScanError ? error.line : 0;
				const why =
					error instanceof ScanError
						? error.message
						: `the file cannot be read as UTF-8 text (${error instanceof Error ? error.message : String(error)})`;
				report.add("unparseable", shown, why, { line });
				node.resolvedAliases = node.aliases.size;
				continue;
			}
		}
		const from = [...node.aliases].map((listed) => ({
			listed,
			real: node.real,
		}));
		node.resolvedAliases = node.aliases.size;
		node.edges.length = 0;
		for (const ref of node.scan?.refs ?? []) {
			const outcomes = dedupe(resolver.resolve(from, ref));
			node.edges.push({ ref, outcomes });
			for (const o of outcomes) {
				if (o.kind === "file") touch(o.at);
				else if (o.kind === "untrusted") for (const f of o.files) touch(f);
			}
		}
	}
	return nodes;
}

function dedupe(outcomes: readonly Outcome[]): Outcome[] {
	const seen = new Map<string, Outcome>();
	for (const o of outcomes) {
		const key =
			o.kind === "file"
				? `f${o.at.real}`
				: o.kind === "problem"
					? `p${o.reason}`
					: o.kind === "untrusted"
						? `u${o.name}${o.reason}`
						: `${o.kind}${o.name}`;
		if (!seen.has(key)) seen.set(key, o);
	}
	const good = [...seen.values()].filter((o) => o.kind !== "problem");
	return good.length > 0 ? good : [...seen.values()];
}

/** src-relative, lower-case paths of a node's aliases under src/ (for the rules). */
export function srcPaths(root: string, node: GraphNode): string[] {
	const src = join(root, "src");
	return [...node.aliases]
		.filter((p) => isInside(p, src) && p !== src)
		.map((p) => toPosix(relative(src, p)).toLowerCase())
		.sort();
}

export function displayNode(root: string, node: GraphNode): string {
	const src = join(root, "src");
	if (isInside(node.real, src)) return display(root, node.real);
	const listed = [...node.aliases].filter((p) => isInside(p, src)).sort()[0];
	return display(root, listed ?? node.real);
}
