/** Violations and their deterministic order (D-030, BC-10). */
import { ruleById } from "./rules.js";

export interface Violation {
	readonly rule: string;
	/** Project-relative posix path of the file the finding is in. */
	readonly file: string;
	/** 1-based line, 0 when the finding is about the whole file. */
	readonly line: number;
	/** The specifier or construct as written ("" for a file-level finding). */
	readonly specifier: string;
	/** The resolved target: a project path, `node:x`, a package name, or "" when none. */
	readonly imported: string;
	/** For a transitive finding: the files from a root to the target. */
	readonly chain: readonly string[];
	/** Why, and what to do about it. */
	readonly detail: string;
}

export class Report {
	private readonly found = new Map<string, Violation>();
	add(
		rule: string,
		file: string,
		detail: string,
		extra: Partial<
			Pick<Violation, "line" | "specifier" | "imported" | "chain">
		> & {
			/** What to do, in place of the rule's own remedy (review BR3-3). */
			readonly remedy?: string;
		} = {},
	): void {
		const v: Violation = {
			rule,
			file,
			line: extra.line ?? 0,
			specifier: extra.specifier ?? "",
			imported: extra.imported ?? "",
			chain: extra.chain ?? [],
			detail: `${detail}; ${extra.remedy ?? ruleById(rule).remedy}`,
		};
		this.found.set(
			[v.rule, v.file, v.line, v.specifier, v.imported].join("\0"),
			v,
		);
	}
	list(): Violation[] {
		return [...this.found.values()].sort(
			(a, b) =>
				cmp(a.file, b.file) ||
				a.line - b.line ||
				cmp(a.rule, b.rule) ||
				cmp(a.specifier, b.specifier) ||
				cmp(a.imported, b.imported) ||
				cmp(a.chain.join(" "), b.chain.join(" ")),
		);
	}
}
export const cmp = (a: string, b: string): number =>
	a < b ? -1 : a > b ? 1 : 0;
