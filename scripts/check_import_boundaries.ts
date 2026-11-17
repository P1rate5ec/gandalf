/**
 * Import-boundary check for src/ (CLAUDE.md invariants 1 and 5, architecture "Modules",
 * D-030 / SEC-8). It fails closed: anything it cannot read, resolve or trust is a violation.
 * Usage: tsx scripts/check_import_boundaries.ts [projectRoot]
 * Exit 0 when clean ("import boundaries: ok"); exit 1 with one line per violation, then a count.
 *
 * The pieces live in scripts/import_boundaries/. Two independent readers say what a file loads:
 * esbuild_reader (the esbuild tsx runs this code with) and lexer + scan + crosscheck (a second
 * reader, and the only one that sees code-loading constructs); readers joins them. Then project
 * (package.json, pnpm-lock.yaml, tsconfig, package trust), resolve (Node / TypeScript NodeNext
 * / tsx resolution), rules and direct (the declarative tables and the one-edge rules), listing
 * (src/ and its layout), graph (the walk), evaluate and closures (the rules), report and check.
 *
 * What no static check can see (D-030 adds a run-time control for invariant 1): code built at
 * run time (a computed property reaching `eval` or `Function`, `globalThis[name]`), a module
 * registry or tool registry handed in by start-up code, loader hooks and flags given to the
 * process (`--import`, `--require`, `NODE_OPTIONS`, `NODE_PATH`, `--preserve-symlinks`), the
 * contents of trusted third-party packages (they are leaves of the graph), and files changed
 * after the check ran.
 */
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkImportBoundaries } from "./import_boundaries/check.js";
import { stopReaders } from "./import_boundaries/esbuild_reader.js";
import type { Violation } from "./import_boundaries/report.js";

export {
	type CheckOptions,
	checkImportBoundaries,
} from "./import_boundaries/check.js";
export { stopReaders } from "./import_boundaries/esbuild_reader.js";
export type { Violation } from "./import_boundaries/report.js";
export { RULES, type Rule } from "./import_boundaries/rules.js";
export {
	extractModuleSpecifiers,
	scanSource,
} from "./import_boundaries/scan.js";

/** A chain longer than this is printed as its first and last files and its length. */
export const MAX_CHAIN_SHOWN = 12;

/** One line: rule, file:line, "specifier" -> target, the chain for a transitive finding, then why. */
export function formatViolation(v: Violation): string {
	const parts = [v.rule, v.line > 0 ? `${v.file}:${v.line}` : v.file];
	if (v.specifier !== "") parts.push(JSON.stringify(v.specifier));
	if (v.imported !== "") parts.push(`-> ${v.imported}`);
	if (v.chain.length > MAX_CHAIN_SHOWN) {
		const head = v.chain.slice(0, MAX_CHAIN_SHOWN / 2);
		const tail = v.chain.slice(-MAX_CHAIN_SHOWN / 2);
		const left = v.chain.length - head.length - tail.length;
		parts.push(
			`via ${head.join(" -> ")} -> ... ${left} more file(s) ... -> ${tail.join(" -> ")} (a chain of ${v.chain.length} files)`,
		);
	} else if (v.chain.length > 0) parts.push(`via ${v.chain.join(" -> ")}`);
	return `${parts.join(" ")}: ${v.detail}`.replace(/[\r\n]+/g, " ");
}

async function main(): Promise<void> {
	const root = resolve(
		process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), ".."),
	);
	let violations: Violation[];
	try {
		violations = checkImportBoundaries(root);
	} finally {
		// esbuild's service ends with the check, so the process exits at once.
		await stopReaders();
	}
	if (violations.length === 0) {
		process.stdout.write("import boundaries: ok\n");
		return;
	}
	for (const violation of violations)
		process.stderr.write(`${formatViolation(violation)}\n`);
	process.stderr.write(
		`import boundaries: ${violations.length} violation(s)\n`,
	);
	process.exitCode = 1;
}

if (
	process.argv[1] !== undefined &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	void main();
}
