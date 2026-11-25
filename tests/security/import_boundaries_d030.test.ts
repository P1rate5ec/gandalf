// SEC-8 / D-030: the import-boundary check fails closed. Each test is named after the
// requirement (BC-n) and, where it reproduces one, the bypass from the earlier reviews
// (SEC-8.n from the 2026-11-14 security review, RB-n and the lockfile-trust findings from
// stages/07_review/output/2026-11-14-r3-boundary-check-review.md). Every fixture is a small
// inert text tree in a temp folder; nothing is executed. Assertions name the rule AND the
// resolved target, so a change that turns a correct resolution into "unresolved" fails.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
	checkImportBoundaries,
	formatViolation,
	type Violation,
} from "../../scripts/check_import_boundaries.js";
import { workDone } from "../../scripts/import_boundaries/work.js";
import {
	makeProject,
	type ProjectSpec,
	removeProjects,
	runToExit,
	type StubPackage,
} from "../support/boundary_project.js";

afterEach(removeProjects);

const run = (spec: ProjectSpec): Violation[] =>
	checkImportBoundaries(makeProject(spec));
const files = (f: Record<string, string>): Violation[] => run({ files: f });
const rules = (v: readonly Violation[]): string[] => [
	...new Set(v.map((x) => x.rule)),
];
const ofRule = (v: readonly Violation[], rule: string) =>
	v.filter((x) => x.rule === rule);
const pairs = (v: readonly Violation[], rule: string) =>
	ofRule(v, rule).map((x) => [x.file, x.imported]);

const SECRET = { "src/owner/secret.ts": "export const secret = 1;\n" };
const R = "src/receptionist/r.ts";
const OWNER_HIT = [R, "src/owner/secret.ts"];

/** The receptionist file imports `spec` with the given statement shape. */
const reaching = (line: string, extra: Record<string, string> = {}) =>
	files({ ...SECRET, ...extra, [R]: `${line}\nexport const r = 1;\n` });

describe("BC-1 every specifier is resolved as Node and TypeScript (NodeNext) resolve it", () => {
	const cases: Array<[string, string, Record<string, string>?]> = [
		[
			"SEC-8.1 a path that leaves src and re-enters",
			`import "../../src/owner/secret.js";`,
		],
		[
			".js written for a .ts file",
			`import { secret } from "../owner/secret.js";`,
		],
		[
			"the .ts extension written",
			`import { secret } from "../owner/secret.ts";`,
		],
		["no extension (tsx)", `import { secret } from "../owner/secret";`],
		["path segments ./a/../../x", `import "./a/../../owner/secret.js";`],
		["percent-encoded characters", `import "../%6fwner/secret.js";`],
		["an encoded dot segment", `import "./%2e%2e/owner/secret.js";`],
		["a query string", `import "../owner/secret.js?v=1";`],
		[
			"a string escape in the specifier",
			`import "..\\u002fowner\\u002fsecret.js";`,
		],
		["SEC-8.9 a file: URL", `import "file://<<ROOT>>/src/owner/secret.js";`],
		["an absolute path", `import "<<ROOT>>/src/owner/secret.js";`],
	];
	for (const [name, line] of cases) {
		test(`BC-1 ${name}`, () => {
			expect(pairs(reaching(line), "no-owner-from-public")).toEqual([
				OWNER_HIT,
			]);
		});
	}

	test("BC-1 a directory index file", () => {
		const v = reaching(`import "../owner";`, {
			"src/owner/index.ts": "export const i = 1;\n",
		});
		expect(pairs(v, "no-owner-from-public")).toEqual([
			[R, "src/owner/index.ts"],
		]);
	});

	test("BC-1 .mjs written for a .mts file", () => {
		const v = reaching(`import "../owner/m.mjs";`, {
			"src/owner/m.mts": "export const m = 1;\n",
		});
		expect(pairs(v, "no-owner-from-public")).toEqual([[R, "src/owner/m.mts"]]);
	});

	test("BC-1 package.json imports (#alias), exact and pattern", () => {
		const v = run({
			files: {
				...SECRET,
				[R]: `import "#owner";\nimport "#deep/secret.js";\n`,
			},
			packageJson: {
				imports: {
					"#owner": "./src/owner/secret.ts",
					"#deep/*": { node: "./src/owner/*" },
				},
			},
		});
		expect(pairs(v, "no-owner-from-public")).toEqual([OWNER_HIT, OWNER_HIT]);
	});

	test("BC-1 self-reference by package name through exports with conditions (review: exports survived)", () => {
		const v = run({
			files: { ...SECRET, [R]: `import "fixture-project/secret";\n` },
			packageJson: {
				exports: {
					"./secret": {
						types: "./src/owner/secret.ts",
						import: "./src/owner/secret.ts",
					},
				},
			},
		});
		expect(pairs(v, "no-owner-from-public")).toEqual([OWNER_HIT]);
	});

	test("BC-1 tsconfig paths with baseUrl", () => {
		const v = reaching(`import "@o/secret.js";`, {
			"tsconfig.json": JSON.stringify({
				compilerOptions: { baseUrl: ".", paths: { "@o/*": ["src/owner/*"] } },
			}),
		});
		expect(pairs(v, "no-owner-from-public")).toEqual([OWNER_HIT]);
	});

	test("BC-1 RB-3 inherited paths resolve against the child's baseUrl", () => {
		const v = reaching(`import "@o/secret.js";`, {
			"config/tsconfig.base.json": JSON.stringify({
				compilerOptions: { paths: { "@o/*": ["owner/*"] } },
			}),
			"tsconfig.json": `{
	// comments are allowed in tsconfig (RB-9)
	"extends": "./config/tsconfig.base.json",
	"compilerOptions": { "baseUrl": "./src", },
}`,
		});
		expect(pairs(v, "no-owner-from-public")).toEqual([OWNER_HIT]);
		expect(ofRule(v, "unparseable")).toEqual([]);
	});

	test("BC-1 RB-9 tsconfig extends a package", () => {
		const v = run({
			files: {
				...SECRET,
				[R]: `import "@o/secret.js";\n`,
				"tsconfig.json": `{ "extends": "@fixture/tsconfig/base.json" }`,
			},
			packages: {
				"@fixture/tsconfig": {
					group: "devDependencies",
					files: {
						"base.json": JSON.stringify({
							compilerOptions: {
								baseUrl: "../../../../../../src",
								paths: { "@o/*": ["owner/*"] },
							},
						}),
					},
				},
			},
		});
		expect(pairs(v, "no-owner-from-public")).toEqual([OWNER_HIT]);
	});

	test("BC-1 a symlinked file resolves to its real path", () => {
		const v = run({
			files: { ...SECRET, [R]: `import "./link.js";\n` },
			symlinks: { "src/receptionist/link.ts": "../owner/secret.ts" },
		});
		expect(pairs(v, "no-owner-from-public")).toEqual([OWNER_HIT]);
	});

	test("BC-1 a symlinked file's own imports resolve from its listed folder too (review: second base survived)", () => {
		const v = run({
			files: {
				...SECRET,
				"elsewhere/l.ts": `import "../owner/secret.js";\n`,
			},
			symlinks: { "src/receptionist/l.ts": "../../elsewhere/l.ts" },
		});
		expect(pairs(v, "no-owner-from-public")).toContainEqual([
			"src/receptionist/l.ts",
			"src/owner/secret.ts",
		]);
	});

	const caseInsensitive = (() => {
		const probe = join(process.cwd(), "PACKAGE.JSON");
		return existsSync(probe);
	})();
	test.runIf(caseInsensitive)(
		"BC-1 a letter-case difference on a case-insensitive disk",
		() => {
			expect(
				pairs(reaching(`import "../Owner/Secret.js";`), "no-owner-from-public"),
			).toEqual([OWNER_HIT]);
		},
	);

	test("BC-1 RB-10 a package.json main that names a folder resolves (no false report)", () => {
		const v = files({
			"lib/thing/package.json": JSON.stringify({ main: "./dist" }),
			"lib/thing/dist/index.js": "export const t = 1;\n",
			[R]: `import "../../lib/thing";\n`,
		});
		expect(ofRule(v, "unresolved")).toEqual([]);
		expect(pairs(v, "import-leaves-src")).toEqual([
			[R, "lib/thing/dist/index.js"],
		]);
	});
});

describe("BC-2 every form that loads code is seen", () => {
	const forms: Array<[string, string, string?]> = [
		["default import", `import { secret } from "../owner/secret.js";`],
		["side-effect import", `import "../owner/secret.js";`],
		["import type", `import type { secret } from "../owner/secret.js";`],
		["export star from", `export * from "../owner/secret.js";`],
		["export named from", `export { secret } from "../owner/secret.js";`],
		[
			"export type from (review: dropped)",
			`export type { secret } from "../owner/secret.js";`,
		],
		["dynamic import()", `await import("../owner/secret.js");`],
		[
			"SEC-8.2 template-literal import() without substitutions",
			"await import(`../owner/secret.js`);",
		],
		["import.meta.resolve", `import.meta.resolve("../owner/secret.js");`],
		[
			"a type query typeof import()",
			`type T = typeof import("../owner/secret.js");`,
		],
		["a triple-slash reference", `/// <reference path="../owner/secret.ts" />`],
		[
			"comments between the tokens",
			`import /* x */ ( /* y */ "../owner/secret.js");`,
		],
		[
			"inside a template substitution",
			// biome-ignore lint/suspicious/noTemplateCurlyInString: the fixture is source text that holds a template
			'const t = `${await import("../owner/secret.js")}`;',
		],
		[
			"an import attribute",
			`import d from "../owner/secret.js" with { type: "javascript" };`,
		],
	];
	for (const [name, line] of forms) {
		test(`BC-2 ${name}`, () => {
			expect(pairs(reaching(line), "no-owner-from-public")).toEqual([
				OWNER_HIT,
			]);
		});
	}

	test("BC-2 require(), require.resolve and import x = require() in CommonJS files", () => {
		const v = files({
			...SECRET,
			"src/receptionist/a.cjs": `const s = require("../owner/secret.js");\nmodule.exports = s;\n`,
			"src/receptionist/b.cjs": `require.resolve("../owner/secret.js");\n`,
			"src/receptionist/c.cts": `import s = require("../owner/secret.js");\nexport = s;\n`,
		});
		expect(pairs(v, "no-owner-from-public")).toEqual([
			["src/receptionist/a.cjs", "src/owner/secret.ts"],
			["src/receptionist/b.cjs", "src/owner/secret.ts"],
			["src/receptionist/c.cts", "src/owner/secret.ts"],
		]);
	});

	const nonLiteral: Array<[string, string]> = [
		["SEC-8.3 a computed import()", "const n = 'x'; await import(n);"],
		[
			"a template import() with a substitution",
			// biome-ignore lint/suspicious/noTemplateCurlyInString: the fixture is source text that holds a template
			"const n = 'x'; await import(`../owner/${n}.js`);",
		],
		[
			"a concatenated import()",
			`const n = "x"; await import("../owner/" + n);`,
		],
		["a computed require()", "const n = 'x'; require(n);"],
		[
			"SEC-8.4 createRequire",
			`import { createRequire } from "node:module";\nconst req = createRequire(import.meta.url);\nreq("../owner/secret.js");`,
		],
		["require held in a variable", "const r = require;\nr('x');"],
		["require.cache", "delete require.cache['x'];"],
		["process.getBuiltinModule", `process.getBuiltinModule("child_process");`],
		[
			"a computed import.meta.resolve",
			"const n = 'x'; import.meta.resolve(n);",
		],
		["module.require", "const n = 'x'; module.require(n);"],
		["CommonJS loader internals", "module.constructor._load('x');"],
	];
	for (const [name, line] of nonLiteral) {
		test(`BC-2 ${name} under src/ is a violation in any folder`, () => {
			const v = files({
				"src/services/s.ts": `${line}\nexport const s = 1;\n`,
			});
			expect(rules(v)).toEqual(["non-literal-load"]);
			expect(v[0]?.file).toBe("src/services/s.ts");
		});
	}

	test("BC-2 RB-8 a class or object method named import or require is not a load", () => {
		const v = files({
			"src/services/s.ts": `export class A {\n\timport(x: string): string {\n\t\treturn x;\n\t}\n\trequire(y: number) {\n\t\treturn y;\n\t}\n}\nexport const o = { import(z: string) { return z; }, require: 1 };\nexport const p = o.require;\nexport const q = new A().import("x");\n`,
		});
		expect(v).toEqual([]);
	});

	test("BC-2 a property called require or import is not a load", () => {
		const v = files({
			"src/services/s.ts": `interface O { readonly require?: readonly string[] }\nexport const f = (o: O) => o.require ?? [];\nexport const g = { require: ["X"] };\n`,
		});
		expect(v).toEqual([]);
	});
});

describe("BC-3 every source extension is scanned", () => {
	for (const ext of [
		".ts",
		".tsx",
		".mts",
		".cts",
		".js",
		".jsx",
		".mjs",
		".cjs",
		".d.ts",
	]) {
		test(`BC-3 SEC-8.8 a ${ext} file in a public folder`, () => {
			const file = `src/receptionist/r${ext}`;
			const v = files({
				...SECRET,
				[file]: `import { secret } from "../owner/secret.js";\nexport const r = secret;\n`,
			});
			expect(pairs(v, "no-owner-from-public")).toEqual([
				[file, "src/owner/secret.ts"],
			]);
		});
	}

	test("BC-3 RB-8 JSX and a generic arrow in .tsx are read", () => {
		const v = files({
			...SECRET,
			"src/receptionist/v.tsx": `import { secret } from "../owner/secret.js";\nexport const id = <T,>(x: T) => x;\nexport const V = () => <div className="a">{secret}</div>;\n`,
		});
		expect(pairs(v, "no-owner-from-public")).toEqual([
			["src/receptionist/v.tsx", "src/owner/secret.ts"],
		]);
		expect(ofRule(v, "unparseable")).toEqual([]);
	});

	test("BC-3 an apostrophe in JSX text cannot swallow an import (esbuild reads the JSX; a .tsx file is a layout violation too, BR3-1)", () => {
		const v = files({
			...SECRET,
			"src/receptionist/v.tsx": `export const V = () => <p>don't</p>; import "../owner/secret.js"; const x = "a"; //'\n`,
		});
		expect(v.map((x) => [x.rule, x.file, x.imported])).toEqual([
			["src-layout", "src/receptionist/v.tsx", ""],
			["no-owner-from-public", "src/receptionist/v.tsx", "src/owner/secret.ts"],
		]);
	});

	test("BC-3 an imported .json file is a node of the graph", () => {
		const v = reaching(
			`import data from "../owner/data.json" with { type: "json" };`,
			{
				"src/owner/data.json": "{}",
			},
		);
		expect(pairs(v, "no-owner-from-public")).toEqual([
			[R, "src/owner/data.json"],
		]);
	});

	test("BC-3 a native .node addon or an unknown extension under src is a violation, not a skip", () => {
		const v = files({
			"src/services/addon.node": "not really a binary",
			"src/services/thing.wasm": "\u0000asm",
			"src/services/notes.txt": "hello",
			"src/services/s.ts": "export const s = 1;\n",
		});
		expect(pairs(v, "src-file-type")).toEqual([
			["src/services/addon.node", ""],
			["src/services/notes.txt", ""],
			["src/services/thing.wasm", ""],
		]);
	});

	test("BC-3 migrations data and JSON are understood (near miss)", () => {
		const v = files({
			"src/db/migrations/0000_init.sql": "select 1;",
			"src/db/migrations/meta/_journal.json": "{}",
			"src/db/client.ts": "export const c = 1;\n",
		});
		expect(v).toEqual([]);
	});
});

describe("BC-4 the check is transitive from every public root and names the chain", () => {
	test("BC-4 SEC-8.5 a chain through cli/", () => {
		const v = files({
			...SECRET,
			[R]: `import "../cli/helper.js";\n`,
			"src/cli/helper.ts": `import "../owner/secret.js";\n`,
		});
		const hit = ofRule(v, "no-owner-from-public");
		expect(hit.map((x) => [x.file, x.imported, x.chain])).toEqual([
			[
				"src/cli/helper.ts",
				"src/owner/secret.ts",
				[R, "src/cli/helper.ts", "src/owner/secret.ts"],
			],
		]);
	});

	test("BC-4 SEC-8.6 a policy chain through cli/ to the owner-only services", () => {
		const v = files({
			"src/services/owner/negotiation_policy.ts": "export const p = 1;\n",
			"src/tools/public/t.ts": `import "../../cli/policy.js";\n`,
			"src/cli/policy.ts": `import "../services/owner/negotiation_policy.js";\n`,
		});
		expect(ofRule(v, "no-owner-from-public").map((x) => x.chain)).toEqual([
			[
				"src/tools/public/t.ts",
				"src/cli/policy.ts",
				"src/services/owner/negotiation_policy.ts",
			],
		]);
	});

	test("BC-4 SEC-8.7 a chain through tools/registry", () => {
		const v = files({
			"src/tools/owner/t.ts": "export const t = 1;\n",
			"src/tools/public/p.ts": `import "../registry.js";\n`,
			"src/tools/registry.ts": `import "./owner/t.js";\n`,
		});
		expect(ofRule(v, "no-owner-from-public").map((x) => x.chain)).toEqual([
			[
				"src/tools/public/p.ts",
				"src/tools/registry.ts",
				"src/tools/owner/t.ts",
			],
		]);
	});

	test("BC-4 a cli file that wires public code is a public root (the brain server)", () => {
		const v = files({
			...SECRET,
			"src/http/brain/app.ts": "export const app = 1;\n",
			"src/cli/brain_server.ts": `import "../http/brain/app.js";\nimport "./wiring.js";\n`,
			"src/cli/wiring.ts": `import "../owner/secret.js";\n`,
		});
		expect(ofRule(v, "no-owner-from-public").map((x) => x.chain)).toEqual([
			["src/cli/brain_server.ts", "src/cli/wiring.ts", "src/owner/secret.ts"],
		]);
	});

	test("BC-4 a cli file that wires no public code may use owner code (near miss)", () => {
		const v = files({
			...SECRET,
			"src/cli/owner_tool.ts": `import "../owner/secret.js";\n`,
		});
		expect(v).toEqual([]);
	});

	test("BC-4 a chain through scripts/, a re-export file and a .d.ts", () => {
		const v = files({
			...SECRET,
			[R]: `export * from "../services/again.js";\n`,
			"src/services/again.ts": `export type { T } from "./types.js";\n`,
			"src/services/types.d.ts": `export type T = typeof import("../../scripts/s.js");\n`,
			"scripts/s.ts": `export * from "../src/owner/secret.js";\n`,
		});
		expect(ofRule(v, "no-owner-from-public").map((x) => x.chain)).toEqual([
			[
				R,
				"src/services/again.ts",
				"src/services/types.d.ts",
				"scripts/s.ts",
				"src/owner/secret.ts",
			],
		]);
	});

	test("BC-4 a cycle terminates", () => {
		const v = files({
			[R]: `import "./b.js";\n`,
			"src/receptionist/b.ts": `import "./r.js";\n`,
		});
		expect(v).toEqual([]);
	});

	test("BC-4 RB-11 the work on a chain grows linearly with its length, and a 3000-file chain is checked", () => {
		// RB-11 was a walk that rebuilt each node's chain: quadratic in the chain's depth. The
		// check counts its work deterministically (scripts/import_boundaries/work.ts), so the
		// growth is measured by steps, not by the clock (the test's timeout is the only deadline).
		const chainOf = (n: number) => {
			const f: Record<string, string> = { ...SECRET };
			for (let i = 0; i < n; i++)
				f[`src/services/c${i}.ts`] =
					i === n - 1
						? `import "../owner/secret.js";\n`
						: `import "./c${i + 1}.js";\n`;
			f[R] = `import "../services/c0.js";\n`;
			const v = files(f);
			return { v, work: workDone() };
		};
		const half = chainOf(1500);
		const full = chainOf(3000);
		// Every file is read once and every import resolved once.
		expect([half.work.reads, half.work.resolutions]).toEqual([1502, 1501]);
		expect([full.work.reads, full.work.resolutions]).toEqual([3002, 3001]);
		// Twice the files, about twice the walk steps (a quadratic walk gives about four times).
		const ratio = full.work.steps / half.work.steps;
		expect(ratio).toBeGreaterThan(1.9);
		expect(ratio).toBeLessThan(2.1);
		const hit = ofRule(full.v, "no-owner-from-public");
		expect(hit).toHaveLength(1);
		expect(hit[0]?.chain).toHaveLength(3002);
	});

	test("BC-4 a symlinked folder inside a public folder is listed (review: survived)", () => {
		const v = run({
			files: { ...SECRET, "shared/x.ts": `import "../src/owner/secret.js";\n` },
			symlinks: { "src/receptionist/shared": "../../shared" },
		});
		expect(pairs(v, "no-owner-from-public")).toContainEqual([
			"src/receptionist/shared/x.ts",
			"src/owner/secret.ts",
		]);
	});
});

describe("BC-5 code-loading modules and constructs are refused in the public closure", () => {
	const mods = [
		"node:vm",
		"vm",
		"node:worker_threads",
		"worker_threads",
		"node:child_process",
		"child_process",
		"node:module",
		"module",
		"node:cluster",
		"node:inspector",
		"node:repl",
		"node:wasi",
	];
	for (const mod of mods) {
		test(`BC-5 ${mod}`, () => {
			const v = reaching(`import * as m from "${mod}";\nexport const x = m;`);
			expect(pairs(v, "public-no-code-loading")).toEqual([
				[R, mod.startsWith("node:") ? mod : `node:${mod}`],
			]);
		});
	}

	const constructs: Array<[string, string]> = [
		["eval", `eval("1");`],
		["indirect eval", `(0, eval)("1");`],
		["globalThis.eval", `globalThis.eval("1");`],
		["new Function", `new Function("return 1");`],
		["Function()", `Function("return 1")();`],
		["Function passed on", `Reflect.construct(Function, ["return 1"]);`],
		["a constructor call", `(() => 1).constructor("return 1");`],
		["a computed constructor", `const c = (() => 1)["constructor"];`],
	];
	for (const [name, line] of constructs) {
		test(`BC-5 ${name}`, () => {
			const v = reaching(line);
			expect(rules(v)).toEqual(["public-no-code-loading"]);
		});
	}

	test("BC-5 reached through a chain names it", () => {
		const v = files({
			[R]: `import "../services/run.js";\n`,
			"src/services/run.ts": `import { spawn } from "node:child_process";\nexport const s = spawn;\n`,
		});
		expect(
			ofRule(v, "public-no-code-loading").map((x) => [
				x.file,
				x.imported,
				x.chain,
			]),
		).toEqual([
			["src/services/run.ts", "node:child_process", [R, "src/services/run.ts"]],
		]);
	});

	test("BC-5 outside the public closure the modules are allowed (near miss); a .constructor.name read is allowed by both readers (ruling 1 on the printed scan)", () => {
		const tree = {
			"src/cli/ci.ts": `import { spawn } from "node:child_process";\nimport vm from "node:vm";\nexport const s = [spawn, vm];\n`,
			[R]: `export const n = (() => 1).constructor.name;\n`,
		};
		expect(
			checkImportBoundaries(makeProject({ files: tree }), {
				readers: { esbuild: false },
			}),
		).toEqual([]);
		expect(files(tree)).toEqual([]);
	});
});

describe("BC-6 fail closed", () => {
	test("BC-6 a missing src/ is an error, not clean", () => {
		expect(rules(files({ "README.md": "x" }))).toEqual(["no-source"]);
	});
	test("BC-6 an empty src/ is an error, not clean", () => {
		const v = files({ "src/.keep": "" });
		expect(rules(v)).toContain("no-source");
	});
	test("BC-6 RB-9 a missing project root is a violation, not a stack trace", () => {
		const v = checkImportBoundaries(
			join(process.cwd(), "var", "no-such-root-xyz"),
		);
		expect(rules(v)).toEqual(["no-source"]);
	});
	test("BC-6 an unresolvable relative import names the file and specifier", () => {
		const v = files({ "src/services/s.ts": `import "./missing.js";\n` });
		expect(v.map((x) => [x.rule, x.file, x.specifier])).toEqual([
			["unresolved", "src/services/s.ts", "./missing.js"],
		]);
	});
	test("BC-6 RB-2 a bare specifier that resolves nowhere is reported", () => {
		const v = run({
			files: { [R]: `import "@o/secret";\n` },
			autoPackages: false,
		});
		// The package rules still apply to the bare name: the receptionist imports no package.
		expect(v.map((x) => [x.rule, x.file, x.specifier])).toEqual([
			["package-not-allowed", R, "@o/secret"],
			["unresolved", R, "@o/secret"],
		]);
	});
	test("BC-6 an unterminated string is unparseable", () => {
		const v = files({
			"src/services/s.ts": `const s = "abc\nexport const t = 1;\n`,
		});
		expect(v.map((x) => [x.rule, x.file, x.line])).toEqual([
			["unparseable", "src/services/s.ts", 1],
		]);
	});
	test("BC-6 RB-4 a slash after default is a regex: the import after it is seen", () => {
		const v = reaching(`export default /'/; import "../owner/secret.ts"; //'`);
		expect(pairs(v, "no-owner-from-public")).toEqual([OWNER_HIT]);
	});
	test("BC-6 a slash after an object literal's brace is division (review: survived)", () => {
		const v = reaching(`const y = {} / 2; import "../owner/secret.js"; // /`);
		expect(pairs(v, "no-owner-from-public")).toEqual([OWNER_HIT]);
	});
	test("BC-6 RB-8 regex after a block, await, yield and of are read", () => {
		const v = reaching(
			`if (1) {}\n/x/.test("a");\nasync function f() { await /x/; }\nfunction* g() { yield /x/; }\nfor (const m of /x/g[Symbol.iterator] ?? []) {}\nclass K {}\nexport const k = [K, f, g];\nimport "../owner/secret.js";`,
		);
		expect(pairs(v, "no-owner-from-public")).toEqual([OWNER_HIT]);
		expect(ofRule(v, "unparseable")).toEqual([]);
	});
	test("BC-6 where the lexer's guess after } is wrong, the other reading still finds the import", () => {
		// A class expression's } is followed by division; the lexer guesses a block (regex).
		const v = reaching(
			`const C = class {} / 1; import "../owner/secret.js"; // /`,
		);
		expect(pairs(v, "no-owner-from-public")).toEqual([OWNER_HIT]);
		expect(ofRule(v, "unparseable")).toEqual([]);
	});
	test("BC-6 more ambiguous slashes than the lexer will explore: esbuild reads the file, nothing is refused", () => {
		const v = files({
			"src/services/s.ts": "if (1) {} /x/.test('a');\n".repeat(7),
		});
		expect(v).toEqual([]);
	});
	test("BC-6 TypeScript's non-null x! before a slash is read both ways", () => {
		const v = reaching(
			`const n = { a: 2 }.a! / 2; import "../owner/secret.js"; // /`,
		);
		expect(pairs(v, "no-owner-from-public")).toEqual([OWNER_HIT]);
	});
	test("BC-6 RB-8 a unicode-escaped identifier is decoded, not refused", () => {
		const v = files({
			"src/services/s.ts": `const \\u0061b = 1;\nexport const c = ab;\n`,
		});
		expect(v).toEqual([]);
	});
	test("BC-6 an escaped require is still seen (and a .cjs file is a layout violation, BR3-1)", () => {
		const v = files({
			"src/services/s.cjs": `const n = "x"; \\u0072equire(n);\n`,
		});
		expect(rules(v)).toEqual(["src-layout", "non-literal-load"]);
	});
	test("BC-6 an import after a slash the lexer must read both ways is seen by each reader", () => {
		// A slash after a closing class-expression brace: the lexer tries both readings.
		const line = `const C = class {} / 1 / 2; import "../owner/secret.js"; // /`;
		for (const readers of [undefined, { esbuild: false }, { lexer: false }]) {
			const v = checkImportBoundaries(
				makeProject({
					files: { ...SECRET, [R]: `${line}\nexport const r = 1;\n` },
				}),
				readers === undefined ? undefined : { readers },
			);
			expect(pairs(v, "no-owner-from-public"), JSON.stringify(readers)).toEqual(
				[OWNER_HIT],
			);
			expect(rules(v)).toEqual(["no-owner-from-public"]);
		}
	});
	test("BC-6 invalid UTF-8 is unparseable", () => {
		const root = makeProject({
			files: { "src/services/ok.ts": "export const o = 1;\n" },
		});
		writeFileSync(
			join(root, "src/services/bad.ts"),
			Buffer.from([0x69, 0x6d, 0xff, 0xfe, 0x0a]),
		);
		expect(checkImportBoundaries(root).map((x) => [x.rule, x.file])).toEqual([
			["unparseable", "src/services/bad.ts"],
		]);
	});
	test("BC-6 RB-9 a malformed tsconfig.json is a violation, not a stack trace", () => {
		const v = files({
			"tsconfig.json": "{ nope",
			"src/services/s.ts": "export const s = 1;\n",
		});
		expect(v.map((x) => [x.rule, x.file])).toEqual([
			["unparseable", "tsconfig.json"],
		]);
	});
	test("BC-6 a malformed package.json is a violation", () => {
		const root = makeProject({
			files: { "src/services/s.ts": "export const s = 1;\n" },
		});
		writeFileSync(join(root, "package.json"), "{ nope");
		expect(checkImportBoundaries(root).map((x) => [x.rule, x.file])).toEqual([
			["unparseable", "package.json"],
		]);
	});
	test("BC-6 a data: or https: URL import is unresolved", () => {
		const v = files({
			"src/services/s.ts": `import "data:text/javascript,export default 1";\nimport "https://example.invalid/x.js";\n`,
		});
		expect(v.map((x) => x.rule)).toEqual(["unresolved", "unresolved"]);
	});
});

describe("BC-7 third-party packages are trusted only when declared, locked and installed from the registry", () => {
	const adapter = (spec: string) => ({
		"src/adapters/llm/a.ts": `import x from "${spec}";\nexport const a = x;\n`,
	});
	// An adapter whose allow-list row names zod (BR-3), for tests that need a clean zod import.
	const zodAdapter = () => ({
		"src/adapters/eval_models/a.ts": `import x from "zod";\nexport const a = x;\n`,
	});

	test("BC-7 lockfile layout 1: a scoped package with a peer suffix in the lockfile", () => {
		expect(
			run({
				files: adapter("@anthropic-ai/sdk"),
				packages: {
					"@anthropic-ai/sdk": { version: "1.8.0", peerSuffix: "(zod@4.6.7)" },
				},
			}),
		).toEqual([]);
	});
	test("BC-7 lockfile layout 2: a long virtual-store folder name that pnpm shortens with a hash", () => {
		expect(
			run({
				files: {
					"src/db/c.ts": `import { drizzle } from "drizzle-orm/pglite";\nexport const c = drizzle;\n`,
				},
				packages: {
					"drizzle-orm": {
						version: "0.45.4",
						peerSuffix:
							"(@electric-sql/pglite@0.5.16)(@opentelemetry/api@1.10.0)(pg@8.23.1)",
						storeFolder:
							"drizzle-orm@0.45.4_@electric-sql+pglite@0.5.16_@opentelemetry+api_vcsq6ganll75untbrbpashjkny",
					},
				},
			}),
		).toEqual([]);
	});
	test("BC-7 a hoisted layout (node-linker=hoisted)", () => {
		expect(run({ files: zodAdapter(), layout: "hoisted" })).toEqual([]);
	});
	test("BC-7 a devDependency and an optionalDependency are trusted (BR-2 then refuses the dev one in src/)", () => {
		const v = run({
			files: {
				"src/services/s.ts": `import "dev-pkg";\nimport "opt-pkg";\n`,
			},
			packages: {
				"dev-pkg": { group: "devDependencies" },
				"opt-pkg": { group: "optionalDependencies" },
			},
		});
		expect(v.map((x) => [x.rule, x.imported])).toEqual([
			["dev-dependency-in-src", "dev-pkg"],
			["package-not-allowed", "opt-pkg"],
		]);
	});

	const untrusted: Array<[string, StubPackage]> = [
		[
			"not declared in package.json (a transitive package)",
			{ undeclared: true },
		],
		["declared but not in the lockfile", { unlocked: true }],
		[
			"declared as file:",
			{ declared: "file:vendor/zod", lockVersion: "file:vendor/zod" },
		],
		[
			"declared as link:",
			{ declared: "link:../zod", lockVersion: "link:../zod" },
		],
		[
			"declared as a git URL",
			{
				declared: "git+https://example.invalid/zod.git",
				lockVersion: "git+https://example.invalid/zod.git#abc",
			},
		],
		[
			"declared with the workspace: protocol",
			{ declared: "workspace:*", lockVersion: "link:packages/zod" },
		],
		["declared as an npm: alias", { declared: "npm:other@^1.0.0" }],
		["installed version differs from the lockfile", { lockVersion: "9.9.9" }],
		[
			"a hand-written package.json name that differs",
			{ manifest: { name: "other", version: "1.0.0", main: "index.js" } },
		],
	];
	for (const [name, pkg] of untrusted) {
		test(`BC-7 untrusted: ${name}`, () => {
			const v = run({ files: adapter("zod"), packages: { zod: pkg } });
			expect(v.map((x) => [x.rule, x.file, x.specifier])).toContainEqual([
				"package-untrusted",
				"src/adapters/llm/a.ts",
				"zod",
			]);
		});
	}

	test("BC-7 a patched dependency is untrusted", () => {
		const root = makeProject({ files: zodAdapter() });
		const lock = join(root, "pnpm-lock.yaml");
		const text = readFileSync(lock, "utf8").replace(
			"importers:",
			"patchedDependencies:\n  zod@1.0.0:\n    hash: abc\n    path: patches/zod.patch\n\nimporters:",
		);
		writeFileSync(lock, text);
		expect(rules(checkImportBoundaries(root))).toEqual(["package-untrusted"]);
	});

	test("BC-7 a missing lockfile makes every package untrusted", () => {
		expect(rules(run({ files: zodAdapter(), noLockfile: true }))).toEqual([
			"package-untrusted",
		]);
	});

	test("BC-7 a local folder that shadows a package name", () => {
		const v = run({
			files: {
				...adapter("zod"),
				"src/adapters/llm/node_modules/zod/package.json": JSON.stringify({
					name: "zod",
					version: "1.0.0",
					main: "index.js",
				}),
				"src/adapters/llm/node_modules/zod/index.js": `import "../../../../owner/secret.js";\n`,
				...SECRET,
			},
			packages: { zod: {} },
		});
		expect(ofRule(v, "package-untrusted").map((x) => x.file)).toEqual([
			"src/adapters/llm/a.ts",
		]);
		expect(rules(v)).toContain("src-layout");
	});

	test("BC-7 RB-1 a node_modules entry that is a symlink into src/owner", () => {
		const v = run({
			files: {
				...SECRET,
				"src/owner/index.ts": "export const i = 1;\n",
				[R]: `import "zod";\n`,
			},
			autoPackages: false,
			packages: { zod: { notInstalled: true } },
			symlinks: { "node_modules/zod": "../src/owner" },
		});
		expect(rules(v)).toContain("package-untrusted");
		expect(ofRule(v, "no-owner-from-public").map((x) => x.file)).toContain(R);
	});

	test("BC-7 RB-1 a pnpm file: copy under .pnpm is walked and its chain to owner code named", () => {
		const v = run({
			files: { ...SECRET, [R]: `import "evil";\n` },
			autoPackages: false,
			packages: {
				evil: {
					declared: "file:vendor/evil",
					lockVersion: "file:vendor/evil",
					storeFolder: "evil@file+vendor+evil",
					files: {
						"index.js": `import "../../../../../src/owner/secret.js";\n`,
					},
				},
			},
		});
		// The file: dependency points into the project, so it is refused at package.json too (BR-11).
		expect(ofRule(v, "package-untrusted").map((x) => x.file)).toEqual([
			"package.json",
			R,
		]);
		expect(ofRule(v, "no-owner-from-public").map((x) => x.chain)).toEqual([
			[
				R,
				"node_modules/.pnpm/evil@file+vendor+evil/node_modules/evil/index.js",
				"src/owner/secret.ts",
			],
		]);
	});

	test("BC-7 RB-1 a hand-vendored package importing a package that is a symlink to src/owner", () => {
		const v = run({
			files: {
				...SECRET,
				"src/owner/index.ts": "export const i = 1;\n",
				[R]: `import "vend";\n`,
				"node_modules/vend/package.json": JSON.stringify({
					name: "vend",
					version: "1.0.0",
					main: "index.js",
				}),
				"node_modules/vend/index.js": `import "inner";\n`,
			},
			autoPackages: false,
			symlinks: {
				"node_modules/vend/node_modules/inner": "../../../src/owner",
			},
		});
		const hit = ofRule(v, "no-owner-from-public");
		expect(hit.map((x) => x.file)).toEqual(["node_modules/vend/index.js"]);
		expect(hit[0]?.chain[0]).toBe(R);
	});

	test("BC-7 RB-1 a package nested inside another package's node_modules is not the project's (shadow)", () => {
		// The nested copy carries the locked name and version, so only the location gives it away.
		const v = run({
			files: {
				...SECRET,
				[R]: `import "vend";\n`,
				"node_modules/vend/package.json": JSON.stringify({
					name: "vend",
					version: "1.0.0",
					main: "index.js",
				}),
				"node_modules/vend/index.js": `import "zod";\n`,
				"node_modules/vend/node_modules/zod/package.json": JSON.stringify({
					name: "zod",
					version: "1.0.0",
					main: "index.js",
				}),
				"node_modules/vend/node_modules/zod/index.js": `import "../../../../src/owner/secret.js";\n`,
			},
			autoPackages: false,
			packages: { zod: {} },
		});
		expect(ofRule(v, "no-owner-from-public").map((x) => x.file)).toEqual([
			"node_modules/vend/node_modules/zod/index.js",
		]);
	});

	test("BC-7 RB-1 node_modules/<name> that really lives outside node_modules, with a matching package.json", () => {
		const v = run({
			files: {
				...SECRET,
				[R]: `import "zod";\n`,
				"vendor/zod/package.json": JSON.stringify({
					name: "zod",
					version: "1.0.0",
					main: "index.js",
				}),
				"vendor/zod/index.js": `import "../../src/owner/secret.js";\n`,
			},
			autoPackages: false,
			packages: { zod: { notInstalled: true } },
			symlinks: { "node_modules/zod": "../vendor/zod" },
		});
		// The link into the project is refused where it is too (BR-11).
		expect(ofRule(v, "package-untrusted").map((x) => x.file)).toEqual([
			"node_modules/zod",
			R,
		]);
		expect(ofRule(v, "no-owner-from-public").map((x) => x.chain)).toEqual([
			[R, "vendor/zod/index.js", "src/owner/secret.ts"],
		]);
	});

	test("BC-7 a declared, locked package whose main points outside its own folder is untrusted", () => {
		const v = run({
			files: { ...SECRET, [R]: `import "zod";\n` },
			packages: {
				zod: {
					manifest: {
						name: "zod",
						version: "1.0.0",
						main: "../../../../../src/owner/secret.js",
					},
				},
			},
		});
		expect(rules(v)).toContain("package-untrusted");
		expect(ofRule(v, "no-owner-from-public").map((x) => x.imported)).toEqual([
			"src/owner/secret.ts",
		]);
	});

	test("BC-7 a package subpath that climbs out of the package", () => {
		const v = run({
			files: { ...SECRET, [R]: `import "zod/../../src/owner/secret.js";\n` },
		});
		expect(rules(v)).toContain("package-untrusted");
	});
});

describe("BC-8 the evals rules, the evals data folder and a pure domain", () => {
	test("BC-8 src/evals imports no owner code, directly or through a chain", () => {
		const v = files({
			...SECRET,
			"src/evals/a.ts": `import "./b.js";\n`,
			"src/evals/b.ts": `import "../owner/secret.js";\n`,
		});
		// Every file under src/evals is a root, so the shortest chain starts at b.ts.
		expect(ofRule(v, "evals-no-owner").map((x) => x.chain)).toEqual([
			["src/evals/b.ts", "src/owner/secret.ts"],
		]);
	});
	test("BC-8 src/evals imports no vendor SDK", () => {
		const v = files({
			"src/evals/a.ts": `import A from "@anthropic-ai/sdk";\nexport const a = A;\n`,
		});
		expect(rules(v)).toEqual(["vendor-sdk-only-in-adapters"]);
	});
	test("BC-8 only the evaluation and the practice-call commands import src/evals", () => {
		const v = files({
			"src/evals/h.ts": "export const h = 1;\n",
			"src/evals/ports.ts": "export const p = 1;\n",
			"src/cli/eval_callers.ts": `import "../evals/h.js";\n`,
			"src/cli/practice.ts": `import "../evals/h.js";\n`,
			"src/owner/o.ts": `import "../evals/h.js";\n`,
			"src/cli/other.ts": `import "../evals/h.js";\n`,
			"src/services/s.ts": `import "../evals/h.js";\n`,
			"src/adapters/eval_models/m.ts": `import "../../evals/ports.js";\nimport "../../evals/h.js";\n`,
		});
		expect(pairs(v, "evals-only-from-eval-cli")).toEqual([
			["src/adapters/eval_models/m.ts", "src/evals/h.ts"],
			["src/cli/other.ts", "src/evals/h.ts"],
			["src/owner/o.ts", "src/evals/h.ts"],
			["src/services/s.ts", "src/evals/h.ts"],
		]);
	});
	test("BC-8 nothing outside src/evals and its CLI names the evals/ data folder", () => {
		const v = files({
			"evals/scenarios/a.yaml": "x: 1\n",
			"src/services/a.ts": `export const u = new URL("../../evals/scenarios/a.yaml", import.meta.url);\n`,
			"src/services/b.ts": `import { join } from "node:path";\nexport const p = join(process.cwd(), "evals", "x");\n`,
			"src/services/c.ts":
				// biome-ignore lint/suspicious/noTemplateCurlyInString: the fixture is source text that holds a template
				"export const t = (root: string) => `${root}/evals/scenarios`;\n",
			"src/services/d.ts": `export const f = "file://<<ROOT>>/evals/a.yaml";\n`,
			"src/evals/e.ts": `export const ok = new URL("../../evals/a.yaml", import.meta.url);\n`,
			"src/cli/eval_callers.ts": `export const ok = "evals/scenarios";\n`,
			"src/services/near.ts": `export const n = "src/evals/ports.ts";\nexport const m = "evaluations";\n`,
		});
		expect(ofRule(v, "evals-data-only-in-evals").map((x) => x.file)).toEqual([
			"src/services/a.ts",
			"src/services/b.ts",
			"src/services/c.ts",
			"src/services/d.ts",
		]);
	});
	for (const [folder, target, rel] of [
		["automations", "adapters", "../../adapters/clock/system.js"],
		["approvals", "services", "../../services/s.js"],
		["jobs", "http", "../../http/h.js"],
		["automations/engine", "cli", "../../../cli/c.js"],
		["approvals", "db", "../../db/client.js"],
	] as const) {
		test(`BC-8 src/domain/${folder} may not import src/${target}`, () => {
			const v = files({
				"src/adapters/clock/system.ts": "export const x = 1;\n",
				"src/services/s.ts": "export const x = 1;\n",
				"src/http/h.ts": "export const x = 1;\n",
				"src/cli/c.ts": "export const x = 1;\n",
				"src/db/client.ts": "export const x = 1;\n",
				[`src/domain/${folder}/x.ts`]: `import "${rel}";\n`,
			});
			expect(rules(v)).toEqual(["domain-pure"]);
		});
	}
	for (const mod of [
		"node:fs",
		"node:net",
		"node:http",
		"node:https",
		"node:child_process",
		"fs",
	]) {
		test(`BC-8 src/domain stays pure: ${mod}`, () => {
			const v = files({ "src/domain/automations/x.ts": `import "${mod}";\n` });
			expect(rules(v)).toEqual(["domain-pure"]);
		});
	}
	test("BC-8 src/domain imports no vendor SDK", () => {
		const v = files({
			"src/domain/jobs/x.ts": `import "@anthropic-ai/sdk";\n`,
		});
		expect(rules(v).sort()).toEqual([
			"domain-pure",
			"vendor-sdk-only-in-adapters",
		]);
	});
});

describe("BC-6 / RB-5 / RB-6 / RB-7 the layout of src/ is known", () => {
	test("RB-5 an owner folder that is a symlink to outside src is still owner code", () => {
		const v = run({
			files: {
				"elsewhere/owner/secret.ts": "export const s = 1;\n",
				[R]: `import "../owner/secret.js";\n`,
			},
			symlinks: { "src/owner": "../elsewhere/owner" },
		});
		expect(ofRule(v, "no-owner-from-public").map((x) => x.file)).toEqual([R]);
		expect(ofRule(v, "src-layout").map((x) => x.file)).toEqual(["src/owner"]);
	});
	test("RB-6 a layer folder in another letter case is refused and still classified", () => {
		const v = files({
			"src/Owner/secret.ts": "export const s = 1;\n",
			[R]: `import "../Owner/secret.js";\n`,
		});
		expect(ofRule(v, "src-layout").map((x) => x.file)).toEqual(["src/Owner"]);
		expect(ofRule(v, "no-owner-from-public").map((x) => x.file)).toEqual([R]);
	});
	test("RB-7 a new top-level folder under src is refused until it is in the table", () => {
		expect(
			pairs(
				files({ "src/voice/entry.ts": "export const v = 1;\n" }),
				"src-layout",
			),
		).toEqual([["src/voice", ""]]);
	});
	test("RB-7 a new folder under src/http is refused until it is in the table", () => {
		expect(
			pairs(
				files({ "src/http/voice/entry.ts": "export const v = 1;\n" }),
				"src-layout",
			),
		).toEqual([["src/http/voice", ""]]);
	});
	test("a nested package.json or tsconfig under src is refused", () => {
		const v = files({
			"src/services/package.json": "{}",
			"src/services/tsconfig.json": "{}",
			"src/services/s.ts": "export const s = 1;\n",
		});
		expect(pairs(v, "src-layout")).toEqual([
			["src/services/package.json", ""],
			["src/services/tsconfig.json", ""],
		]);
	});
});

describe("BC-10 the output names rule, file, specifier, target and chain, in a fixed order", () => {
	test("BC-10 RB-12 one formatted line carries everything and a remedy", () => {
		const v = files({
			...SECRET,
			[R]: `import "../cli/helper.js";\n`,
			"src/cli/helper.ts": `\nimport { secret } from "../owner/secret.js";\n`,
		});
		const hit = ofRule(v, "no-owner-from-public")[0] as Violation;
		expect(hit).toMatchObject({
			rule: "no-owner-from-public",
			file: "src/cli/helper.ts",
			line: 2,
			specifier: "../owner/secret.js",
			imported: "src/owner/secret.ts",
			chain: [R, "src/cli/helper.ts", "src/owner/secret.ts"],
		});
		const line = formatViolation(hit);
		expect(
			line.startsWith(
				'no-owner-from-public src/cli/helper.ts:2 "../owner/secret.js" -> src/owner/secret.ts via src/receptionist/r.ts -> src/cli/helper.ts -> src/owner/secret.ts: ',
			),
		).toBe(true);
		expect(line).not.toContain("\n");
		expect(hit.detail.length).toBeGreaterThan(20);
	});

	test("BC-10 the order is deterministic and sorted by file, line, rule", () => {
		const f = {
			...SECRET,
			"src/tools/public/z.ts": `import "../../owner/secret.js";\n`,
			"src/receptionist/b.ts": `import "./missing.js";\nimport "../owner/secret.js";\n`,
			"src/receptionist/a.ts": `import "../owner/secret.js";\n`,
		};
		const first = files(f);
		const second = files(f);
		expect(first.map(formatViolation)).toEqual(second.map(formatViolation));
		expect(first.map((x) => [x.file, x.line, x.rule])).toEqual([
			["src/receptionist/a.ts", 1, "no-owner-from-public"],
			["src/receptionist/b.ts", 1, "unresolved"],
			["src/receptionist/b.ts", 2, "no-owner-from-public"],
			["src/tools/public/z.ts", 1, "no-owner-from-public"],
			// tools may not import src/owner at all (the tools layer rule) as well.
			["src/tools/public/z.ts", 1, "tools-layer"],
		]);
	});

	test("BC-10 the command: exit 0 and ok when clean, exit 1 with one line per violation", async () => {
		const tsx = join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs");
		const script = join(process.cwd(), "scripts", "check_import_boundaries.ts");
		const clean = makeProject({
			files: { "src/services/s.ts": "export const s = 1;\n" },
		});
		// Each run is awaited to its own exit (the test's timeout is the only deadline).
		const ok = await runToExit(process.execPath, [tsx, script, clean]);
		expect([ok.status, ok.stdout]).toEqual([0, "import boundaries: ok\n"]);
		const dirty = makeProject({
			files: {
				...SECRET,
				[R]: `import "../owner/secret.js";\nimport "./gone.js";\n`,
			},
		});
		const bad = await runToExit(process.execPath, [tsx, script, dirty]);
		expect(bad.status).toBe(1);
		const lines = bad.stderr.trimEnd().split("\n");
		expect(lines).toHaveLength(3);
		expect(lines[0]).toMatch(
			/^no-owner-from-public src\/receptionist\/r\.ts:1 /,
		);
		expect(lines[1]).toMatch(
			/^unresolved src\/receptionist\/r\.ts:2 "\.\/gone\.js"/,
		);
		expect(lines[2]).toBe("import boundaries: 2 violation(s)");
	});
});
