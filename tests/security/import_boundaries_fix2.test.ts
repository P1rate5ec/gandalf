// Fix round 2 of the import-boundary check (stages/07_review/output/2026-11-16-boundary-check-
// review.md, "Re-review of fix round 1"). Each test is named after the finding (BR2-n), the
// second ruling on the reader (WORDS) or the mutation survivor (MS2-n) it closes. Fixtures are
// small inert text trees in temp folders, adopted from the reviewer's runners; nothing in them is
// executed. A test of one reader alone passes `readers` to the check.
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
	type CheckOptions,
	checkImportBoundaries,
	formatViolation,
	type Violation,
} from "../../scripts/check_import_boundaries.js";
import { CHECKER_ROOT } from "../../scripts/import_boundaries/check.js";
import { EsbuildReader } from "../../scripts/import_boundaries/esbuild_reader.js";
import { printedFindings } from "../../scripts/import_boundaries/loading_words.js";
import { ScanError, scanSource } from "../../scripts/import_boundaries/scan.js";
import {
	makeProject,
	type ProjectSpec,
	removeProjects,
} from "../support/boundary_project.js";

afterEach(removeProjects);

const LEXER_ONLY: CheckOptions = { readers: { esbuild: false } };
const ESBUILD_ONLY: CheckOptions = { readers: { lexer: false } };
const run = (spec: ProjectSpec, options?: CheckOptions): Violation[] =>
	checkImportBoundaries(makeProject(spec), options);
const files = (f: Record<string, string>, options?: CheckOptions) =>
	run({ files: f }, options);
const on = (v: readonly Violation[], file: string, rule?: string) =>
	v.filter((x) => x.file === file && (rule === undefined || x.rule === rule));
const specs = (v: readonly Violation[], file: string, rule: string) =>
	on(v, file, rule).map((x) => x.specifier);

const OWNER = {
	"src/owner/secret.ts": "export const s = 1;\n",
	"src/owner/secret.cts": "module.exports = { s: 1 };\n",
};
const A = "src/receptionist/a.ts";
/** An escaped slash inside a string literal (its value is "/"). */
const U = "\\u002f";
const CODE = "public-no-code-loading";
/**
 * A function the lexer gives up on: seven divisions that start a line, each read both ways, are
 * more readings than it tries (review BR-8); 18 lines.
 */
const GIVE_UP = `export function f(a: number, b: number): number[] {\n\treturn [\n${Array.from({ length: 7 }, () => "\t\ta\n\t\t\t/ b,\n").join("")}\t];\n}\n`;

describe("BR2-1 `of`, `await` and `yield` before `++`, `--` or `!` and then `/` are ambiguous", () => {
	// The lexer alone, on the token scan: the construct after the slash must be seen.
	for (const word of ["of", "await", "yield"])
		for (const op of ["++", "--", "!"])
			test(`BR2-1 the lexer reads \`${word}${op} / 2\` both ways and sees the eval after it`, () => {
				const text = `let ${word} = 1;\nexport const v = ${word}${op} / 2 + eval("1") / 3;\n`;
				const scan = scanSource(text, { crossCheck: "report" });
				expect(scan.findings.map((f) => [f.construct, f.line])).toContainEqual([
					"eval",
					2,
				]);
			});

	// The reviewer's fixtures (runners/readers.ts X1 to X5): each caught by each reader alone.
	const X: Record<
		string,
		{
			file: string;
			text: string;
			esbuild: [rule: string, specifier: string];
			lexer: [rule: string, specifierOrImported: string];
		}
	> = {
		"X1 of++ / then getBuiltinModule createRequire (ts)": {
			file: A,
			text: `let of = 0;\nexport const v = of++ / 2 + process.getBuiltinModule("module").createRequire(import.meta.url)("..${U}owner${U}secret.js").s / 3;\n`,
			esbuild: [CODE, "getBuiltinModule"],
			lexer: ["non-literal-load", "getBuiltinModule"],
		},
		"X2 of++ / then module.require (cts)": {
			file: "src/receptionist/a.cts",
			text: `let of = 0;\nmodule.exports = of++ / 2 + module.require("..${U}owner${U}secret.cts").s / 3;\n`,
			esbuild: [CODE, "require"],
			lexer: ["no-owner-from-public", "src/owner/secret.cts"],
		},
		"X3 of! / then Function (ts)": {
			file: A,
			text: `declare const of: number | undefined;\nexport const v = of! / 2 + Function("return 1")() / 3;\n`,
			esbuild: [CODE, "Function"],
			lexer: [CODE, "Function"],
		},
		"X4 of-- / then .constructor (ts)": {
			file: A,
			text: "let of = 9;\nexport const v = of-- / 2 + (async () => 1).constructor.length / 3;\n",
			esbuild: [CODE, "constructor"],
			lexer: [CODE, ".constructor"],
		},
		"X5 await++ in cts then module.require": {
			file: "src/receptionist/a.cts",
			text: `var await = 0;\nmodule.exports = await++ / 2 + module.require("..${U}owner${U}secret.cts").s / 3;\n`,
			// esbuild refuses `await` as a name in a .cts file: the file is unparseable.
			esbuild: ["unparseable", ""],
			lexer: ["no-owner-from-public", "src/owner/secret.cts"],
		},
	};
	for (const [name, x] of Object.entries(X)) {
		test(`BR2-1 ${name}: caught by both readers`, () => {
			const v = files({ ...OWNER, [x.file]: x.text });
			expect(on(v, x.file).length).toBeGreaterThan(0);
		});
		test(`BR2-1 ${name}: caught by the esbuild output alone`, () => {
			const v = files({ ...OWNER, [x.file]: x.text }, ESBUILD_ONLY);
			const [rule, word] = x.esbuild;
			expect(specs(v, x.file, rule)).toContain(word);
		});
		test(`BR2-1 ${name}: caught by the corrected lexer alone`, () => {
			const v = files({ ...OWNER, [x.file]: x.text }, LEXER_ONLY);
			const [rule, what] = x.lexer;
			expect(
				on(v, x.file, rule).some(
					(f) => f.specifier === what || f.imported === what,
				),
			).toBe(true);
		});
	}
	test("BR2-1 near miss: `of / 2` as a plain division is still clean", () => {
		const v = files({
			[A]: "declare const of: number;\nexport const v = of / 2;\n",
		});
		expect(v).toEqual([]);
	});
});

describe("BR2-2 code loading in a file the lexer cannot read is seen in esbuild's output", () => {
	const AP = "export const A = () => <p>Don't</p>;\n";
	const NO_AP = "export const A = () => <p>Do</p>;\n";
	const bodies: Record<string, [string, string]> = {
		evalValue: ['const run = eval;\nexport const v = run("1");\n', "eval"],
		reflectFn: [
			'export const F = Reflect.construct(Function, ["return 1"]);\n',
			"Function",
		],
		destrCtor: [
			"const { constructor: AF } = async () => 1;\nexport const f = AF;\n",
			"constructor",
		],
		evalOwner: [
			"const run = eval;\nexport const m = run('import(\"../owner/secret.js\")');\n",
			"eval",
		],
		globalFn: ['export const F = globalThis["Function"];\n', "Function"],
		newFn: ['export const F = new Function("return 1");\n', "Function"],
	};
	/** name -> [file, text, word, whether the lexer can read it] */
	const C: Record<string, [string, string, string, boolean]> = {};
	for (const [name, [body, word]] of Object.entries(bodies)) {
		C[`${name} [ts]`] = [A, body, word, true];
		C[`${name} [tsx, no apostrophe]`] = [
			"src/receptionist/a.tsx",
			NO_AP + body,
			word,
			true,
		];
		C[`${name} [tsx, one JSX apostrophe]`] = [
			"src/receptionist/a.tsx",
			AP + body,
			word,
			false,
		];
	}
	C["N4 seven `of / n` lines, eval as a value"] = [
		A,
		`declare const of: number;\n${Array.from({ length: 7 }, (_, i) => `export const q${i} = of / ${i + 2};\n`).join("")}const run = eval;\nexport const v = run("1");\n`,
		"eval",
		true,
	];
	C["N5 a function the lexer gives up on, eval as a value"] = [
		A,
		`${GIVE_UP}const run = eval;\nexport const v = run("1");\n`,
		"eval",
		false,
	];
	const G = "let of = 0;\nexport const v = of++ / 2;\n";
	C["G1 escaped eval name, indirect"] = [
		A,
		"const run = \\u0065val;\nexport const m = run('import(\"../owner/secret.js\")');\n",
		"eval",
		true,
	];
	C["G2 escaped Function name"] = [
		A,
		'export const F = new \\u0046unction("return 1");\n',
		"Function",
		true,
	];
	C["G3 of++ / then eval as a value"] = [
		A,
		`${G}const run = eval;\nexport const m = run('import("../owner/secret.js")');\n`,
		"eval",
		true,
	];
	C["G4 of++ / then Reflect.construct(Function)"] = [
		A,
		`${G}export const F = Reflect.construct(Function, ["return 1"]);\n`,
		"Function",
		true,
	];
	C["G5 of++ / then a destructured constructor"] = [
		A,
		`${G}const { constructor: AF } = async () => 1;\nexport const f = AF;\n`,
		"constructor",
		true,
	];
	C["G6 of++ / then getBuiltinModule taken"] = [
		A,
		`${G}export const g = globalThis.process.getBuiltinModule;\n`,
		"getBuiltinModule",
		true,
	];
	for (const [name, [file, text, word, lexerReads]] of Object.entries(C)) {
		const tree = { ...OWNER, [file]: text };
		test(`BR2-2 ${name}: the lexer ${lexerReads ? "reads" : "cannot read"} it`, () => {
			const read = () =>
				scanSource(text, {
					jsx: file.endsWith("x"),
					crossCheck: "report",
				});
			if (lexerReads) expect(read).not.toThrow();
			else expect(read).toThrow(ScanError);
		});
		test(`BR2-2 ${name}: refused by both readers`, () => {
			expect(on(files(tree), file, CODE).length).toBeGreaterThan(0);
		});
		test(`BR2-2 ${name}: refused by the esbuild output alone, naming the word`, () => {
			expect(specs(files(tree, ESBUILD_ONLY), file, CODE)).toContain(word);
		});
		test(`BR2-2 ${name}: refused by the lexer alone${lexerReads ? ", whose scan names it" : ""}`, () => {
			const v = on(files(tree, LEXER_ONLY), file);
			expect(v.length).toBeGreaterThan(0);
			if (lexerReads) {
				const scan = scanSource(text, {
					jsx: file.endsWith("x"),
					crossCheck: "report",
				});
				expect(scan.findings.length).toBeGreaterThan(0);
			} else expect(v.map((x) => x.rule)).toContain("unparseable");
		});
	}
});

describe("WORDS the second ruling: code-loading words in esbuild's printed output of public files", () => {
	const one = (text: string, options?: CheckOptions, file = A) =>
		files({ [file]: text }, options);
	test("WORDS a string that contains a word is refused, saying which word and what to do", () => {
		const v = one(
			'export const help = "never eval user input";\n',
			ESBUILD_ONLY,
		);
		expect(v.map((x) => [x.rule, x.file, x.line, x.specifier])).toEqual([
			[CODE, A, 1, "eval"],
		]);
		const line = formatViolation(v[0] as Violation);
		expect(line).toMatch(/"eval"/);
		expect(line).toMatch(/string or (?:regular expression|pattern)/);
		expect(line).toMatch(/moved out of the public closure or rewritten/);
	});
	test("WORDS a word right after an escape such as \\n is still a word", () => {
		const v = one('export const s = "line one\\neval";\n', ESBUILD_ONLY);
		expect(specs(v, A, CODE)).toEqual(["eval"]);
	});
	test("WORDS a regular expression that contains a word is refused", () => {
		const v = one("export const r = /Function/;\n", ESBUILD_ONLY);
		expect(specs(v, A, CODE)).toEqual(["Function"]);
	});
	test("WORDS the line is the source line of the word", () => {
		const v = one(
			"// a comment\nexport const a = 1;\n\nexport const b = [a, eval];\n",
			ESBUILD_ONLY,
		);
		expect(on(v, A, CODE).map((x) => x.line)).toEqual([4]);
	});
	test("WORDS only whole words: evaluate, evals, Functions, myeval, eval_ are clean", () => {
		const v = one(
			'export const w = ["evaluate", "evals", "Functions", "myeval", "eval_", "dlopened"];\nexport const evaluate = 1;\n',
		);
		expect(v).toEqual([]);
	});
	test("WORDS a class's own constructor declaration is clean", () => {
		const v = one(
			"export class P { constructor(private readonly x: number) {} get y() { return this.x; } }\nexport class Q extends P { constructor() { super(1); } }\n",
		);
		expect(v).toEqual([]);
	});
	for (const [name, text] of [
		[
			"a .constructor read",
			"export const n = (e: Error) => e.constructor.length;\n",
		],
		["a string naming constructor", 'export const k = "constructor";\n'],
		[
			"a computed constructor method",
			'export class D { ["constructor"]() {} }\n',
		],
	] as const)
		test(`WORDS constructor in any other form is refused: ${name}`, () => {
			expect(specs(one(text, ESBUILD_ONLY), A, CODE)).toContain("constructor");
		});
	for (const word of [
		"createRequire",
		"getBuiltinModule",
		"dlopen",
		"_load",
		"_resolveFilename",
		"_compile",
		"_linkedBinding",
	])
		test(`WORDS ${word} anywhere in public output is refused`, () => {
			expect(
				specs(one(`export const k = "${word}";\n`, ESBUILD_ONLY), A, CODE),
			).toContain(word);
		});
	test("WORDS binding is refused where the file names process, and as a property name (a string that is exactly the word, BR3-2), and clean in a sentence where the file does not name process", () => {
		expect(
			specs(
				one('export const b = (process as any)["binding"];\n', ESBUILD_ONLY),
				A,
				CODE,
			),
		).toContain("binding");
		// BR3-2: a string that is exactly the word is the printed form of P["binding"], so it counts.
		expect(specs(one('export const label = "binding";\n'), A, CODE)).toEqual([
			"binding",
		]);
		expect(one('export const label = "not binding";\n')).toEqual([]);
	});
	test("WORDS require: a literal require esbuild reported is clean (the .cts files are layout violations, BR3-1); any other require is refused", () => {
		const tree = {
			"src/receptionist/b.cts": "module.exports = { b: 1 };\n",
		};
		const ok = files(
			{
				...tree,
				"src/receptionist/a.cts":
					'const b = require("./b.cts");\nmodule.exports = b;\n',
			},
			ESBUILD_ONLY,
		);
		expect(ok.map((x) => [x.rule, x.file])).toEqual([
			["src-layout", "src/receptionist/a.cts"],
			["src-layout", "src/receptionist/b.cts"],
		]);
		for (const text of [
			'module.exports = module.require("./b.cts");\n',
			'module.exports = typeof require === "function";\n',
			"module.exports = { require: 1 };\n",
		]) {
			const v = files(
				{ ...tree, "src/receptionist/a.cts": text },
				ESBUILD_ONLY,
			);
			expect(specs(v, "src/receptionist/a.cts", CODE)).toContain("require");
		}
	});
	test("WORDS import.meta: url, dirname and filename are clean; resolve or the object itself is refused", () => {
		expect(
			one(
				"export const u = [import.meta.url, import.meta.dirname, import.meta.filename];\n",
			),
		).toEqual([]);
		for (const text of [
			'export const p = import.meta.resolve("./x.js");\n',
			"export const m = import.meta;\n",
		])
			expect(specs(one(text, ESBUILD_ONLY), A, CODE)).toContain("import.meta");
	});
	test("WORDS the scan applies to the public closure only: a services file may name eval", () => {
		const v = one(
			'export const help = "never eval user input";\n',
			undefined,
			"src/services/s.ts",
		);
		expect(v).toEqual([]);
	});
	test("WORDS a word in a public file reached through a chain is refused there", () => {
		const v = files({
			[A]: 'import { h } from "../services/s.js";\nexport const a = h;\n',
			"src/services/s.ts": 'export const h = "eval";\n',
		});
		expect(on(v, "src/services/s.ts", CODE).map((x) => x.chain)).toEqual([
			[A, "src/services/s.ts"],
		]);
	});
	test("WORDS (BR2-5) no comment survives into the scanned text", () => {
		const text = [
			"#!/usr/bin/env node",
			"/*! legal comment: eval */",
			"/** @license Function */",
			"// line comment: createRequire",
			"/* block comment: getBuiltinModule dlopen */",
			'export const m = await import(/* @vite-ignore */ /* eval */ "./x.js");',
			'export const u = new URL(/* Function */ "./y.js", import.meta.url);',
			"export const p = /* @__PURE__ */ f(/* constructor */ 1);",
			"function f(x: number) { return x; }",
			"enum E { a = 1 }",
			"export const e = E.a; /* trailing eval */",
			"//# sourceMappingURL=eval.js.map",
			"",
		].join("\n");
		const v = files(
			{ [A]: text, "src/receptionist/x.ts": "export const x = 1;\n" },
			ESBUILD_ONLY,
		);
		expect(on(v, A, CODE)).toEqual([]);
	});
	test("WORDS (BR2-5) a comment in a file the lexer gives up on is no longer a finding", () => {
		const v = files({
			[A]: `// never eval(input)\n${GIVE_UP}`,
			"src/services/s.ts": `// we avoid process.getBuiltinModule\n${GIVE_UP}`,
		});
		expect(v).toEqual([]);
	});
	test("WORDS the word list is the scan's own table, so the two cannot drift", async () => {
		const { LOADING_WORDS } = await import(
			"../../scripts/import_boundaries/loading_words.js"
		);
		const scan = readFileSync(
			join(CHECKER_ROOT, "scripts/import_boundaries/scan.ts"),
			"utf8",
		);
		const cases = new Set(
			[...scan.matchAll(/^\t+case "([^"]+)":/gm)].map((m) => m[1]),
		);
		const words = new Set(Object.keys(LOADING_WORDS));
		for (const w of words) expect(cases.has(w), w).toBe(true);
		for (const c of cases)
			expect(
				words.has(c as string) || ["export", "from"].includes(c as string),
				c,
			).toBe(true);
	});
});

describe("BR2-3 one-world-per-closure works on strongly connected components", () => {
	const base = {
		"src/receptionist/r.ts": "export const r = 1;\n",
		"src/owner/o.ts": "export const o = 1;\n",
	};
	const world = (v: readonly Violation[]) =>
		v.filter((x) => x.rule === "one-world-per-closure");
	const cases: Record<
		string,
		[tree: Record<string, string>, reported: string, owner: string[]]
	> = {
		"two files importing each other": [
			{
				...base,
				"src/http/a.ts":
					'import { r } from "../receptionist/r.js";\nimport { b } from "./b.js";\nexport const a = r + b;\n',
				"src/http/b.ts":
					'import { o } from "../owner/o.js";\nimport { a } from "./a.js";\nexport const b = o;\nexport const c = () => a;\n',
			},
			"src/http/a.ts",
			["src/http/a.ts", "src/http/b.ts", "src/owner/o.ts"],
		],
		"a file importing itself": [
			{
				...base,
				"src/http/a.ts":
					'import { r } from "../receptionist/r.js";\nimport { o } from "../owner/o.js";\nimport * as self from "./a.js";\nexport const a = r + o;\nexport const s = () => self;\n',
			},
			"src/http/a.ts",
			["src/http/a.ts", "src/owner/o.ts"],
		],
		"the BR-5 entry point with a cycle": [
			{
				...base,
				"src/index.ts":
					'import { r } from "./receptionist/r.js";\nimport { s } from "./http/server.js";\nexport const a = r + s;\n',
				"src/http/server.ts":
					'import { o } from "../owner/o.js";\nimport { a } from "../index.js";\nexport const s = o;\nexport const c = () => a;\n',
			},
			"src/http/server.ts",
			["src/http/server.ts", "src/owner/o.ts"],
		],
		"a cycle under a cli entry point (reviewer's world2)": [
			{
				...base,
				"src/cli/main.ts":
					'import { a } from "../index_x/a.js";\nexport const m = a;\n',
				"src/index_x/a.ts":
					'import { r } from "../receptionist/r.js";\nimport { b } from "./b.js";\nexport const a = r + b;\n',
				"src/index_x/b.ts":
					'import { o } from "../owner/o.js";\nimport { a } from "./a.js";\nexport const b = o;\nexport const c = () => a;\n',
			},
			"src/index_x/a.ts",
			["src/index_x/a.ts", "src/index_x/b.ts", "src/owner/o.ts"],
		],
	};
	for (const [name, [tree, reported, ownerChain]] of Object.entries(cases))
		test(`BR2-3 ${name}: reported once, at the component, with both chains`, () => {
			const w = world(files(tree));
			expect(w.map((x) => x.file)).toEqual([reported]);
			expect(w[0]?.chain).toEqual(ownerChain);
			expect(w[0]?.detail).toMatch(
				/public code \(.*src\/receptionist\/r\.ts\)/,
			);
			expect(w[0]?.detail).toMatch(/owner code \(.*src\/owner\/o\.ts\)/);
		});
	test("BR2-3 near miss: without the cycle the meeting file alone is reported", () => {
		const w = world(
			files({
				...base,
				"src/http/a.ts":
					'import { r } from "../receptionist/r.js";\nimport { b } from "./b.js";\nexport const a = r + b;\n',
				"src/http/b.ts":
					'import { o } from "../owner/o.js";\nexport const b = o;\n',
			}),
		);
		expect(w.map((x) => x.file)).toEqual(["src/http/a.ts"]);
	});
	test("BR2-3 near miss: a deeper component that meets both is the one reported", () => {
		const w = world(
			files({
				"src/receptionist/r.ts": "export const r = 1;\n",
				"src/receptionist/r2.ts": "export const r2 = 1;\n",
				"src/owner/o.ts": "export const o = 1;\n",
				"src/owner/o2.ts": "export const o2 = 1;\n",
				"src/http/a.ts":
					'import { r } from "../receptionist/r.js";\nimport { o2 } from "../owner/o2.js";\nimport { b } from "./b.js";\nexport const a = r + o2 + b;\n',
				"src/http/b.ts":
					'import { r2 } from "../receptionist/r2.js";\nimport { o } from "../owner/o.js";\nimport { c } from "./c.js";\nexport const b = r2 + o + c;\n',
				"src/http/c.ts":
					'import { b } from "./b.js";\nexport const c = () => b;\n',
			}),
		);
		expect(w.map((x) => x.file)).toEqual(["src/http/b.ts"]);
	});
});

describe("BR2-4 owner files are exempt from the one-world rule (as ruled)", () => {
	test("BR2-4 an owner file that imports public code is not a one-world violation", () => {
		const v = files({
			"src/receptionist/r.ts": "export const r = 1;\n",
			"src/owner/o.ts":
				'import { r } from "../receptionist/r.js";\nexport const o = r;\n',
		});
		expect(v).toEqual([]);
	});
	test("BR2-4 docs/architecture.md says owner files are exempt", () => {
		const doc = readFileSync(
			join(CHECKER_ROOT, "docs/architecture.md"),
			"utf8",
		);
		expect(doc).toMatch(
			/owner\s+files\s+are\s+exempt\s+from\s+`one-world-per-closure`/,
		);
	});
});

describe("BR2-7 a type-only import from a development dependency is allowed", () => {
	const dev = (text: string) =>
		run({
			files: { "src/services/a.ts": text },
			packages: { vitest: { group: "devDependencies" } },
		});
	test("BR2-7 a type-only import of a dev dependency in src is clean", () => {
		expect(
			dev(
				'import type { TestContext } from "vitest";\nexport type T = TestContext;\n',
			),
		).toEqual([]);
	});
	test("BR2-7 near miss: a value import of a dev dependency is still refused", () => {
		const v = dev(
			'import { expect } from "vitest";\nexport const e = expect;\n',
		);
		expect(v.map((x) => [x.rule, x.imported])).toContainEqual([
			"dev-dependency-in-src",
			"vitest",
		]);
	});
});

describe("MS2 mutation survivors that were real gaps", () => {
	const realEsbuild = () => {
		const tsx = realpathSync(
			join(CHECKER_ROOT, "node_modules/tsx/package.json"),
		);
		// biome-ignore lint/suspicious/noExplicitAny: the test drives esbuild's own API.
		return createRequire(tsx)("esbuild") as any;
	};
	test("MS2-1 an esbuild warning attributed to no file in the batch is not ignored (fail closed)", () => {
		const real = realEsbuild();
		const stub = {
			version: real.version,
			stop: () => Promise.resolve(),
			transformSync: (...a: unknown[]) => real.transformSync(...a),
			buildSync: (options: Record<string, unknown>) => {
				const result = real.buildSync(options);
				// The batch build: the same warnings, with their files taken away.
				if (options.entryPoints !== undefined && options.metafile === true)
					return {
						...result,
						// biome-ignore lint/suspicious/noExplicitAny: esbuild's message shape.
						warnings: result.warnings.map((w: any) => ({
							...w,
							location: null,
						})),
					};
				return result;
			},
		};
		const root = makeProject({
			files: {
				"src/services/a.ts": 'export const v = eval("1");\n',
				"src/services/b.ts": "export const b = 1;\n",
			},
		});
		const a = join(realpathSync(root), "src/services/a.ts");
		const b = join(realpathSync(root), "src/services/b.ts");
		const texts = new Map([
			[a, readFileSync(a, "utf8")],
			[b, readFileSync(b, "utf8")],
		]);
		const reads = new EsbuildReader(stub).readAll([a, b], texts);
		const read = reads.get(a);
		expect(read?.ok).toBe(true);
		if (read?.ok !== true) return;
		expect(read.findings.map((f) => [f.kind, f.construct, f.line])).toEqual([
			["code-loading", "eval", 1],
		]);
	});
	test("MS2-2 the second, CommonJS read finds require.resolve (esbuild alone)", () => {
		const v = files(
			{
				...OWNER,
				"src/receptionist/a.cts":
					'module.exports = require.resolve("../owner/secret.cts");\n',
			},
			ESBUILD_ONLY,
		);
		expect(
			on(v, "src/receptionist/a.cts", "no-owner-from-public").map(
				(x) => x.imported,
			),
		).toEqual(["src/owner/secret.cts"]);
	});
	test("MS2-3 the fallback's type-only references, for a file the lexer cannot read", () => {
		const v = files({
			...OWNER,
			"src/receptionist/a.tsx":
				'import type { s } from "../owner/secret.js";\nexport type S = typeof s;\nexport const A = () => <p>Don\'t</p>;\n',
		});
		expect(
			on(v, "src/receptionist/a.tsx", "no-owner-from-public").map(
				(x) => x.imported,
			),
		).toEqual(["src/owner/secret.ts"]);
	});
	test("MS2-4 the fallback's code-loading scan, for a file the lexer cannot read outside the public closure", () => {
		const text = `import { createRequire } from "node:module";\n${GIVE_UP}export const r = createRequire(import.meta.url);\n`;
		expect(() => scanSource(text)).toThrow(ScanError);
		const v = files({ "src/services/s.ts": text });
		expect(
			on(v, "src/services/s.ts", "non-literal-load").map((x) => [
				x.specifier,
				x.line,
			]),
		).toEqual([
			["createRequire", 1],
			["createRequire", 20],
		]);
	});
	test("MS2-5 a finding only esbuild reports reaches the report", () => {
		const v = files(
			{
				"src/services/s.ts":
					"export const load = (name: string) => import(name);\n",
			},
			ESBUILD_ONLY,
		);
		expect(
			on(v, "src/services/s.ts", "non-literal-load").map((x) => [
				x.specifier,
				x.line,
			]),
		).toEqual([["import(<expression>)", 1]]);
	});
	test("MS2-6 a file esbuild cannot print is refused (fail closed)", () => {
		const real = realEsbuild();
		const broken = () => {
			throw new Error("printing failed");
		};
		const stub = {
			version: real.version,
			stop: () => Promise.resolve(),
			transformSync: broken,
			buildSync: (options: Record<string, unknown>) =>
				options.bundle === false ? broken() : real.buildSync(options),
		};
		const root = makeProject({
			files: { [A]: "export const a = 1;\n" },
		});
		const a = join(realpathSync(root), A);
		const reads = new EsbuildReader(stub).readAll(
			[a],
			new Map([[a, readFileSync(a, "utf8")]]),
		);
		const read = reads.get(a);
		expect(read?.ok).toBe(false);
		if (read?.ok === false) expect(read.message).toMatch(/cannot print/);
	});
});

describe("RULING-1 `.constructor.name` is not a finding of the printed scan; every other constructor is", () => {
	const words = (code: string) =>
		printedFindings({ code, lineAt: () => 1 }, [])
			.map((f) => f.construct)
			.filter((c) => c === "constructor");
	test("RULING-1 x.constructor.name.constructor.constructor(...) is caught twice (the two other constructors)", () => {
		expect(
			words('const f=x.constructor.name.constructor.constructor("return 1");'),
		).toEqual(["constructor", "constructor"]);
	});
	test("RULING-1 and in the check, that line is refused", () => {
		const v = files(
			{
				[A]: 'export const f = (x: object) => x.constructor.name.constructor.constructor("return 1");\n',
			},
			ESBUILD_ONLY,
		);
		expect(specs(v, A, CODE)).toEqual(["constructor"]);
	});
	test("RULING-1 the ten real-tree reads (error.constructor.name) are clean", () => {
		const v = files({
			[A]: "export const errorClass = (error: unknown) =>\n\terror instanceof Error ? error.constructor.name : typeof error;\n",
		});
		expect(v).toEqual([]);
	});
	test("RULING-1 x.constructor.name(...) is exempt too: name is a string on a real constructor, so the call cannot reach Function", () => {
		expect(words("const n=x.constructor.name();")).toEqual([]);
	});
	for (const code of [
		"const n=x.constructor.names;",
		"const n=x.constructor.name$;",
		"const n=x.constructor.name_;",
		"const n=x.constructor.name.constructor;",
		"const n=constructor.name;",
		"const n=x.constructor;",
		"const n=x?.constructor;",
		'const n=x["constructor"].name;',
	])
		test(`RULING-1 near miss: ${code} is still a finding`, () => {
			expect(words(code).length).toBeGreaterThan(0);
		});
	test("RULING-1 the lexer's own rule for .constructor.name is unchanged (it allows the read)", () => {
		const scan = scanSource(
			"export const n = (e: Error) => e.constructor.name;\n",
		);
		expect(scan.findings).toEqual([]);
	});
});

describe("RULING-3 named exceptions to the printed scan, each for one file and one word", () => {
	const R = { "src/receptionist/r.ts": "export const r = 1;\n" };
	const LIVE = "src/cli/eval_live.ts";
	const message =
		'import { r } from "../receptionist/r.js";\nexport const say = (out: (s: string) => void) => out(`eval:live: running ` + r);\n';
	const exceptions = async () =>
		(await import("../../scripts/import_boundaries/rules.js")) as unknown as {
			PRINTED_SCAN_EXCEPTIONS: unknown;
		};
	test("RULING-3 the table is exactly this (adding an entry is a deliberate, reviewed edit)", async () => {
		expect((await exceptions()).PRINTED_SCAN_EXCEPTIONS).toEqual([
			{
				file: "src/cli/eval_live.ts",
				word: "eval",
				reason: "the command's own name in its messages",
			},
		]);
	});
	test("RULING-3 the excepted file's message text is not a finding when the lexer reads it", () => {
		expect(files({ ...R, [LIVE]: message })).toEqual([]);
	});
	test("RULING-3 near miss: without the entry the same text is refused", () => {
		const v = files({ ...R, [LIVE]: message }, {
			printedExceptions: [],
		} as CheckOptions);
		expect(specs(v, LIVE, CODE)).toEqual(["eval"]);
	});
	test("RULING-3 a real eval(...) call in the excepted file is still refused, by the lexer", () => {
		const v = files({
			...R,
			[LIVE]: `${message}export const bad = eval("1");\n`,
		});
		expect(on(v, LIVE, CODE).map((x) => [x.line, x.specifier])).toEqual([
			[3, "eval"],
		]);
		expect(on(v, LIVE, CODE)[0]?.detail).toMatch(/^eval can run code/);
	});
	test("RULING-3 the exception does not apply when the lexer cannot read the file", () => {
		const v = files({ ...R, [LIVE]: `${GIVE_UP}${message}` });
		expect(specs(v, LIVE, CODE)).toContain("eval");
	});
	test("RULING-3 the exception does not apply when the lexer is not reading (esbuild alone)", () => {
		const v = files({ ...R, [LIVE]: message }, ESBUILD_ONLY);
		expect(specs(v, LIVE, CODE)).toEqual(["eval"]);
	});
	const STALE = "printed-scan-exception";
	test("RULING-3 an entry whose file no longer has the word is stale, and fails the check", () => {
		const v = files({
			...R,
			[LIVE]:
				'import { r } from "../receptionist/r.js";\nexport const say = (out: (s: string) => void) => out(`live: ` + r);\n',
		});
		expect(v.map((x) => [x.rule, x.file, x.specifier])).toEqual([
			[STALE, LIVE, "eval"],
		]);
		expect(formatViolation(v[0] as Violation)).toMatch(/stale/);
	});
	test("RULING-3 an entry whose file is no longer in the public closure is stale", () => {
		const v = files({
			[LIVE]:
				"export const say = (out: (s: string) => void) => out(`eval:live: x`);\n",
		});
		expect(v.map((x) => [x.rule, x.file])).toEqual([[STALE, LIVE]]);
	});
	test("RULING-3 in this repository, an entry whose file is gone is stale", () => {
		// BR3-4: "this repository" is the checker's own root, not a package.json name.
		const root = makeProject({ files: { ...R } });
		const v = checkImportBoundaries(root, { repositoryRoot: root });
		expect(v.map((x) => [x.rule, x.file])).toEqual([[STALE, LIVE]]);
	});
	for (const file of [
		"src/receptionist/a.ts",
		"src/tools/public/t.ts",
		"src/http/brain/b.ts",
	])
		test(`RULING-3 an entry may never name ${file.split("/").slice(0, -1).join("/")}/: refused, and the hit stands`, () => {
			const v = files({ [file]: 'export const help = "eval";\n' }, {
				printedExceptions: [{ file, word: "eval", reason: "test" }],
			} as CheckOptions);
			expect(v.map((x) => [x.rule, x.file]).sort()).toEqual(
				[
					[CODE, file],
					[STALE, file],
				].sort(),
			);
			expect(
				formatViolation(v.find((x) => x.rule === STALE) as Violation),
			).toMatch(/may not name/);
		});
});
