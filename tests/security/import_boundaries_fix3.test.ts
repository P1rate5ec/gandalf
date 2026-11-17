// The last small round of the import-boundary check (stages/07_review/output/2026-11-16-boundary-
// check-review.md, "Final scoped check of fix round 2"). Each test is named after the finding
// (BR3-n) or the test gap (GAP) it closes. Fixtures are small inert text trees in temp folders,
// adopted from the reviewer's runners; nothing in them is executed.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
	type CheckOptions,
	checkImportBoundaries,
	type Violation,
} from "../../scripts/check_import_boundaries.js";
import { CHECKER_ROOT } from "../../scripts/import_boundaries/check.js";
import { printedFindings } from "../../scripts/import_boundaries/loading_words.js";
import {
	makeProject,
	type ProjectSpec,
	removeProjects,
} from "../support/boundary_project.js";

afterEach(removeProjects);

const ESBUILD_ONLY: CheckOptions = { readers: { lexer: false } };
const run = (spec: ProjectSpec, options?: CheckOptions): Violation[] =>
	checkImportBoundaries(makeProject(spec), options);
const files = (f: Record<string, string>, options?: CheckOptions) =>
	run({ files: f }, options);
const on = (v: readonly Violation[], file: string, rule?: string) =>
	v.filter((x) => x.file === file && (rule === undefined || x.rule === rule));
const specs = (v: readonly Violation[], file: string, rule: string) =>
	on(v, file, rule).map((x) => x.specifier);

const CODE = "public-no-code-loading";
const LAYOUT = "src-layout";
const STALE = "printed-scan-exception";
const A = "src/receptionist/a.ts";
const R = { "src/receptionist/r.ts": "export const r = 1;\n" };
const LIVE = "src/cli/eval_live.ts";
const MESSAGE =
	'import { r } from "../receptionist/r.js";\nexport const say = (out: (s: string) => void) => out(`eval:live: running ` + r);\n';
/** A function the lexer gives up on (seven divisions that start a line; review BR-8). */
const GIVE_UP = `export function f(a: number, b: number): number[] {\n\treturn [\n${Array.from({ length: 7 }, () => "\t\ta\n\t\t\t/ b,\n").join("")}\t];\n}\n`;

describe("BR3-1 under src/ the only source extension is .ts (TypeScript modules only)", () => {
	const BODY: Record<string, string> = {
		cjs: "module.exports = 1;\n",
		cts: "export = 1;\n",
		mjs: "export const x = 1;\n",
		mts: "export const x = 1;\n",
		js: "export const x = 1;\n",
		jsx: "export const x = 1;\n",
		tsx: "export const x = 1;\n",
	};
	for (const [ext, body] of Object.entries(BODY))
		for (const folder of ["services", "receptionist"])
			test(`BR3-1 a .${ext} file in src/${folder}/ is a layout violation`, () => {
				const file = `src/${folder}/x.${ext}`;
				const v = files({
					"src/services/s.ts": "export const s = 1;\n",
					[file]: body,
				});
				const layout = on(v, file, LAYOUT);
				expect(layout.length).toBe(1);
				expect(layout[0]?.detail).toMatch(/TypeScript modules only/);
				expect(layout[0]?.detail).toContain(`.${ext}`);
			});
	test("BR3-1 an upper-case .TS is not .ts: a layout violation", () => {
		const v = files({ "src/services/x.TS": "export const x = 1;\n" });
		expect(specs(v, "src/services/x.TS", LAYOUT)).toEqual([""]);
	});
	test("BR3-1 near miss: .ts and .d.ts files, JSON, and SQL under db/migrations are clean", () => {
		const v = files({
			"src/services/x.ts": "export const x = 1;\n",
			"src/services/types.d.ts": "export type T = number;\n",
			"src/config/c.json": "{}\n",
			"src/db/migrations/0001.sql": "select 1;\n",
		});
		expect(v).toEqual([]);
	});
	test("BR3-1 near miss: a .d.mts declaration is not .ts: a layout violation", () => {
		const v = files({
			"src/services/x.ts": "export const x = 1;\n",
			"src/services/types.d.mts": "export type T = number;\n",
		});
		expect(specs(v, "src/services/types.d.mts", LAYOUT)).toEqual([""]);
	});

	// The reviewer's fixtures (runners/attack2.ts B1 to B1d): require reached as arguments[n].
	const OWNER = {
		"src/owner/secret.ts": "export const s = 1;\n",
		"src/owner/secret.cjs": "module.exports = { s: 1 };\n",
	};
	const B1: Record<string, [file: string, text: string]> = {
		"B1 cjs: require reached as arguments[1]": [
			"src/receptionist/a.cjs",
			'const load = arguments[1];\nmodule.exports = load("../owner/secret.cjs");\n',
		],
		"B1b cjs: arguments destructured": [
			"src/receptionist/a.cjs",
			'const [, load] = arguments;\nmodule.exports = load("../owner/secret.cjs");\n',
		],
		"B1c cts: arguments[1]": [
			"src/receptionist/a.cts",
			'const load = (arguments as unknown as Array<(s: string) => unknown>)[1] as (s: string) => unknown;\nexport = load("../owner/secret.cjs");\n',
		],
		"B1d cjs: module.constructor via arguments[2]": [
			"src/receptionist/a.cjs",
			"const m = arguments[2];\nmodule.exports = m;\n",
		],
	};
	for (const [name, [file, text]] of Object.entries(B1))
		test(`BR3-1 ${name}: refused by the layout rule`, () => {
			const v = files({ ...OWNER, [file]: text });
			expect(specs(v, file, LAYOUT)).toEqual([""]);
			// And the owner .cjs file is refused by the same rule.
			expect(specs(v, "src/owner/secret.cjs", LAYOUT)).toEqual([""]);
		});
	test("BR3-1 the real tree has only .ts, .json and .sql (under db/migrations) under src/", () => {
		const src = join(CHECKER_ROOT, "src");
		const found = new Set<string>();
		const walk = (dir: string): void => {
			for (const name of readdirSync(dir)) {
				const path = join(dir, name);
				if (statSync(path).isDirectory()) walk(path);
				else {
					const rel = relative(src, path).split("\\").join("/");
					const ext = extname(name);
					found.add(
						ext === ".sql" && rel.startsWith("db/migrations/")
							? ".sql (db/migrations)"
							: ext,
					);
				}
			}
		};
		walk(src);
		found.delete(".DS_Store");
		found.delete("");
		expect([...found].sort()).toEqual([".json", ".sql (db/migrations)", ".ts"]);
		expect(
			checkImportBoundaries(CHECKER_ROOT).filter((x) => x.rule === LAYOUT),
		).toEqual([]);
	});
	test("BR3-1 the rule table states the .ts-only layout", async () => {
		const { ruleById } = await import(
			"../../scripts/import_boundaries/rules.js"
		);
		expect(ruleById(LAYOUT).summary).toMatch(/\.ts/);
		expect(ruleById(LAYOUT).summary).toMatch(/TypeScript modules only/);
	});
});

describe("BR3-2 `binding` counts wherever it is a property name, and anywhere in a file that names process", () => {
	test("BR3-2 the reviewer's two files: process re-exported, then .binding in another file, is refused", () => {
		const tree = {
			"src/receptionist/p.ts":
				'import proc from "node:process";\nexport const P = proc as unknown as Record<string, (s: string) => unknown>;\n',
			"src/receptionist/b.ts":
				'import { P } from "./p.js";\nconst k = P.binding;\nexport const fs = k?.("fs");\n',
		};
		expect(specs(files(tree), "src/receptionist/b.ts", CODE)).toEqual([
			"binding",
		]);
		expect(
			specs(files(tree, ESBUILD_ONLY), "src/receptionist/b.ts", CODE),
		).toEqual(["binding"]);
	});
	// The printed forms, as esbuild 0.28.2 prints them (whitespace removed).
	for (const text of [
		"export const a = (P as any).binding;\n",
		"export const a = P?.binding;\n",
		"export const a = P?.binding?.('fs');\n",
		"export const a = P\n\t.binding;\n",
		"export const a = P['binding'];\n",
		"export const a = P[`binding`];\n",
		"export const a = Reflect.get(P, 'binding');\n",
		"const { binding } = P;\nexport const a = binding;\n",
		"const { binding: b } = P;\nexport const a = b;\n",
		"const { a, binding } = P;\nexport const c = [a, binding];\n",
		"const { binding = 1 } = P;\nexport const a = binding;\n",
		"export const f = ({ binding }: any) => binding;\n",
		"export const o = { binding: 1 };\n",
		"export const o = { a: 1, binding: 2 };\n",
		"export const o = { 'binding': 1 };\n",
		"export const o = { binding() {} };\n",
	])
		test(`BR3-2 a property named binding in a file that does not name process is refused: ${JSON.stringify(text)}`, () => {
			const v = files(
				{
					"src/receptionist/p.ts": "export const P: any = {};\n",
					[A]: `import { P } from "./p.js";\n${text}`,
				},
				ESBUILD_ONLY,
			);
			expect(specs(v, A, CODE)).toContain("binding");
		});
	test('BR3-2 near miss: the sentence "This estimate is not binding." in a file that does not name process is clean', () => {
		expect(
			files({ [A]: 'export const note = "This estimate is not binding.";\n' }),
		).toEqual([]);
	});
	test("BR3-2 near miss: a variable named binding that is no property is clean where process is not named", () => {
		expect(
			files({
				[A]: "const binding = 1;\nconst f = (a: number, b: number) => a + b;\nexport const b = ((binding: number) => binding + 1)(binding);\nexport const c = [1, binding];\nexport const d = f(1, binding);\n",
			}),
		).toEqual([]);
	});
	test("BR3-2 near miss: a string that starts with the word but is not exactly it is clean where process is not named", () => {
		expect(
			files({
				[A]: 'export const s = ["binding terms apply", `binding offer`];\n',
			}),
		).toEqual([]);
	});
	test("BR3-2 in a file that names process, binding is refused anywhere, a sentence included", () => {
		const v = files({
			[A]: 'export const tz = process.env.TZ;\nexport const note = "This estimate is not binding.";\n',
		});
		expect(specs(v, A, CODE)).toEqual(["binding"]);
	});
});

describe("BR3-3 the message for a file in a public folder does not advise an exception", () => {
	test("BR3-3 a word in a public folder: no advice to ask for an exception", () => {
		const v = files({ [A]: 'export const help = "never eval user input";\n' });
		expect(on(v, A, CODE).length).toBe(1);
		expect(on(v, A, CODE)[0]?.detail).not.toMatch(/ask for/);
		expect(on(v, A, CODE)[0]?.detail).toMatch(
			/no exception can be granted for a file in a public folder/,
		);
	});
	test("BR3-3 a lexer finding and a builtin in a public folder: no advice to ask for an exception", () => {
		const v = files({
			[A]: 'import "node:vm";\nexport const v = eval("1");\n',
		});
		expect(on(v, A, CODE).length).toBe(2);
		for (const x of on(v, A, CODE)) {
			expect(x.detail).not.toMatch(/ask for/);
			expect(x.detail).toMatch(/no exception can be granted/);
		}
	});
	test("BR3-3 near miss: a file outside the public folders may still be told to ask for a reviewed exception", () => {
		const cli = "src/cli/run.ts";
		const v = files({
			...R,
			[cli]:
				'import { r } from "../receptionist/r.js";\nexport const help = `never eval ` + r;\n',
		});
		expect(on(v, cli, CODE).length).toBe(1);
		expect(on(v, cli, CODE)[0]?.detail).toMatch(/reviewed exception/);
	});
});

describe("BR3-4 an excepted file that is gone is stale in the checker's own repository, whatever package.json says", () => {
	test("BR3-4 the checked root is the checker's repository root, package.json without a name: stale", () => {
		const root = makeProject({
			files: { ...R },
			packageJson: { name: undefined },
		});
		const v = checkImportBoundaries(root, { repositoryRoot: root });
		expect(v.map((x) => [x.rule, x.file])).toEqual([[STALE, LIVE]]);
		expect(v[0]?.detail).toMatch(/the file is gone/);
	});
	test("BR3-4 near miss: another project named like the checker is not its repository: not stale", () => {
		const v = run({ files: { ...R }, packageJson: { name: "nick-ai-os" } });
		expect(v).toEqual([]);
	});
	test("BR3-4 near miss: another project without a name: not stale", () => {
		expect(run({ files: { ...R }, packageJson: { name: undefined } })).toEqual(
			[],
		);
	});
});

describe("BR3-5 an exception not applied because the lexer could not read the file says so", () => {
	test("BR3-5 the lexer refuses the excepted file: 'not applied', not 'stale', and the finding stands", () => {
		const v = files({ ...R, [LIVE]: `${GIVE_UP}${MESSAGE}` });
		expect(specs(v, LIVE, CODE)).toContain("eval");
		const entry = on(v, LIVE, STALE);
		expect(entry.length).toBe(1);
		expect(entry[0]?.detail).toMatch(/not applied/);
		expect(entry[0]?.detail).toMatch(/could not be read with certainty/);
		expect(entry[0]?.detail).not.toMatch(/stale/);
	});
	test("BR3-5 the lexer reads a real eval on the same line as the message: the finding stands, the entry is not stale", () => {
		const v = files({
			...R,
			[LIVE]:
				'import { r } from "../receptionist/r.js";\nexport const v = ["eval: usage", eval("1"), r];\n',
		});
		expect(on(v, LIVE).map((x) => [x.rule, x.line, x.specifier])).toEqual([
			[CODE, 2, "eval"],
		]);
	});
	test("BR3-5 near miss: a stale entry is still called stale", () => {
		const v = files({
			...R,
			[LIVE]:
				'import { r } from "../receptionist/r.js";\nexport const say = () => `live: ` + r;\n',
		});
		expect(on(v, LIVE, STALE)[0]?.detail).toMatch(/stale/);
	});
});

describe("BR3-6 docs/architecture.md states the precise limit and the .ts-only rule", () => {
	const doc = () =>
		readFileSync(join(CHECKER_ROOT, "docs/architecture.md"), "utf8").replace(
			/\s+/g,
			" ",
		);
	test("BR3-6 the precise statement of the registered limit", () => {
		expect(doc()).toContain(
			"a code-loading word is caught only when it appears whole in esbuild's printed text",
		);
		expect(doc()).toMatch(
			/constants esbuild does not fold \(template substitutions, `String\.raw`, variables, `\.join`, `\.slice`, `fromCharCode`\)/,
		);
		expect(doc()).not.toContain(
			"a property name computed from parts that are not constants",
		);
	});
	test("BR3-6 the .ts-only rule", () => {
		expect(doc()).toMatch(
			/the only source extension under `src\/` is `\.ts` \(declarations `\.d\.ts` included\)/,
		);
	});
});

describe("GAP the charset option, a cycle of three files, and the kind of the require exemption", () => {
	const words = (
		code: string,
		refs: Parameters<typeof printedFindings>[1] = [],
	) => printedFindings({ code, lineAt: () => 1 }, refs).map((f) => f.construct);
	test("GAP a non-ASCII letter directly before a word is part of the name: clean (pins charset utf8)", () => {
		// Without charset utf8 esbuild prints the letter as \u{1D44E}, and "eval" would stand alone.
		expect(
			files({ [A]: "export const 𝑎eval = 1;\nexport const e = 'éeval';\n" }),
		).toEqual([]);
	});
	test("GAP near miss: a non-ASCII non-letter directly before a word does not hide it (pins charset utf8)", () => {
		// Without charset utf8 esbuild prints the dash as \u2014, and "4eval" would hide the word.
		expect(
			specs(
				files({ [A]: "export const k = '—eval';\n" }, ESBUILD_ONLY),
				A,
				CODE,
			),
		).toEqual(["eval"]);
	});
	test("GAP a cycle of three files that meets both worlds is reported once, at its first file", () => {
		const v = files({
			...R,
			"src/owner/o.ts": "export const o = 1;\n",
			"src/http/a.ts":
				'import { r } from "../receptionist/r.js";\nimport { b } from "./b.js";\nexport const a = r + b;\n',
			"src/http/b.ts": 'import { c } from "./c.js";\nexport const b = c;\n',
			"src/http/c.ts":
				'import { o } from "../owner/o.js";\nimport { a } from "./a.js";\nexport const c = o;\nexport const d = () => a;\n',
		});
		const w = v.filter((x) => x.rule === "one-world-per-closure");
		expect(w.map((x) => x.file)).toEqual(["src/http/a.ts"]);
		expect(w[0]?.chain).toEqual([
			"src/http/a.ts",
			"src/http/b.ts",
			"src/http/c.ts",
			"src/owner/o.ts",
		]);
		expect(w[0]?.detail).toContain(
			"it imports, and is imported by, src/http/b.ts, src/http/c.ts",
		);
	});
	test("GAP near miss: the same three files without the back edge report the meeting file only", () => {
		const v = files({
			...R,
			"src/owner/o.ts": "export const o = 1;\n",
			"src/http/a.ts":
				'import { r } from "../receptionist/r.js";\nimport { b } from "./b.js";\nexport const a = r + b;\n',
			"src/http/b.ts": 'import { c } from "./c.js";\nexport const b = c;\n',
			"src/http/c.ts":
				'import { o } from "../owner/o.js";\nexport const c = o;\n',
		});
		const w = v.filter((x) => x.rule === "one-world-per-closure");
		expect(w.map((x) => x.file)).toEqual(["src/http/a.ts"]);
		expect(w[0]?.detail).not.toMatch(/is imported by/);
	});
	test("GAP the require exemption is of the kind esbuild recorded: require(x) and require.resolve(x) are not interchangeable", () => {
		const call = [{ kind: "require-call", specifier: "./x.js" }] as const;
		const resolve = [{ kind: "require-resolve", specifier: "./x.js" }] as const;
		expect(words('const a=require("./x.js");', call)).toEqual([]);
		expect(words('const a=require.resolve("./x.js");', resolve)).toEqual([]);
		expect(words('const a=require.resolve("./x.js");', call)).toEqual([
			"require",
		]);
		expect(words('const a=require("./x.js");', resolve)).toEqual(["require"]);
	});
});
