import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { extractModuleSpecifiers } from "../../scripts/check_import_boundaries.js";

/** Every .ts file under `root` (relative to the working directory), posix separators. */
function tsFiles(root: string): string[] {
	return readdirSync(root, { recursive: true, encoding: "utf8" })
		.filter((rel) => rel.endsWith(".ts"))
		.map((rel) => posix.join(root, rel.split("\\").join("/")));
}

/** The src files a file imports through relative specifiers (`.js` resolved to `.ts`). */
function relativeImports(file: string): string[] {
	return extractModuleSpecifiers(readFileSync(join(file), "utf8"))
		.filter((spec) => spec.startsWith("."))
		.map((spec) =>
			posix
				.normalize(posix.join(posix.dirname(file), spec))
				.replace(/\.(js|mjs|cjs)$/, ".ts"),
		);
}

/**
 * Every file under `root` that imports `target` directly or through other files under
 * `root` (the transitive importers), sorted. `target` is a path like "src/a/b.ts".
 */
export function transitiveImporters(root: string, target: string): string[] {
	const importersOf = importers(root);
	const found = new Set<string>();
	const queue = [target];
	for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
		for (const importer of importersOf.get(next) ?? []) {
			if (found.has(importer)) continue;
			found.add(importer);
			queue.push(importer);
		}
	}
	return [...found].sort();
}

/** The project's own files do not change during a test file: their graph is read once. */
const graphs = new Map<string, ReadonlyMap<string, readonly string[]>>();

function importers(root: string): ReadonlyMap<string, readonly string[]> {
	const known = graphs.get(root);
	if (known !== undefined) return known;
	const importersOf = new Map<string, string[]>();
	for (const file of tsFiles(root)) {
		for (const imported of relativeImports(file)) {
			const list = importersOf.get(imported);
			if (list === undefined) importersOf.set(imported, [file]);
			else list.push(file);
		}
	}
	if (root === "src") graphs.set(root, importersOf);
	return importersOf;
}
