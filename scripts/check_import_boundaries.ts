/**
 * Import-boundary check for src/ (CLAUDE.md invariants 1 and 5, architecture "Modules",
 * D-030 / SEC-8). It fails closed: anything it cannot read, resolve or trust is a violation.
 * Usage: tsx scripts/check_import_boundaries.ts [projectRoot]
 * Exit 0 when clean ("import boundaries: ok"); exit 1 with one line per violation, then a count.
 *
 * The pieces live in scripts/import_boundaries/: lexer and scan (what a file loads), project
 * (package.json, pnpm-lock.yaml, tsconfig, package trust), resolve (Node / TypeScript NodeNext
 * / tsx resolution), rules (the declarative rule and layout tables), listing (src/ and its
 * layout), graph (the walk), evaluate (the direct and closure rules), report and check.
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
import type { Violation } from "./import_boundaries/report.js";

export { checkImportBoundaries } from "./import_boundaries/check.js";
export type { Violation } from "./import_boundaries/report.js";
export { RULES, type Rule } from "./import_boundaries/rules.js";
export {
	extractModuleSpecifiers,
	scanSource,
} from "./import_boundaries/scan.js";

/** One line: rule, file:line, "specifier" -> target, the chain for a transitive finding, then why. */
export function formatViolation(v: Violation): string {
	const parts = [v.rule, v.line > 0 ? `${v.file}:${v.line}` : v.file];
	if (v.specifier !== "") parts.push(JSON.stringify(v.specifier));
	if (v.imported !== "") parts.push(`-> ${v.imported}`);
	if (v.chain.length > 0) parts.push(`via ${v.chain.join(" -> ")}`);
	return `${parts.join(" ")}: ${v.detail}`.replace(/[\r\n]+/g, " ");
}

function main(): void {
	const root = resolve(
		process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), ".."),
	);
	const violations = checkImportBoundaries(root);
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
	main();
}
