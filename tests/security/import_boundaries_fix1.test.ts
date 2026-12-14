// Fix round 1 of the import-boundary check (stages/07_review/output/2026-11-16-boundary-check-
// review.md). Each test is named after the finding (BR-n), the ruling on the reader (READER) or
// the mutation survivor (MS-n) it closes. Fixtures are small inert text trees in temp folders,
// adopted from the reviewer's runners; nothing in them is executed. A test of one reader alone
// passes `readers` to the check (both readers read in every other test and in the command).
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";
import {
	type CheckOptions,
	checkImportBoundaries,
	formatViolation,
	type Violation,
} from "../../scripts/check_import_boundaries.js";
import { CHECKER_ROOT } from "../../scripts/import_boundaries/check.js";
import { loadReader } from "../../scripts/import_boundaries/esbuild_reader.js";
import {
	PACKAGE_ALLOW_LIST,
	RULES,
} from "../../scripts/import_boundaries/rules.js";
import {
	makeProject,
	type ProjectSpec,
	removeProjects,
	runToExit,
} from "../support/boundary_project.js";

afterEach(removeProjects);

const LEXER_ONLY: CheckOptions = { readers: { esbuild: false } };
const ESBUILD_ONLY: CheckOptions = { readers: { lexer: false } };
const run = (spec: ProjectSpec, options?: CheckOptions): Violation[] =>
	checkImportBoundaries(makeProject(spec), options);
const files = (f: Record<string, string>, options?: CheckOptions) =>
	run({ files: f }, options);
const rules = (v: readonly Violation[]) =>
	[...new Set(v.map((x) => x.rule))].sort();
const pairs = (v: readonly Violation[], rule: string) =>
	v.filter((x) => x.rule === rule).map((x) => [x.file, x.imported]);

const OWNER = { "src/owner/secret.ts": "export const s = 1;\n" };
const A = "src/receptionist/a.ts";
const HIT = [A, "src/owner/secret.ts"];
/** An escaped slash inside a string literal (its value is "/"). */
const U = "\\u002f";

describe("READER the imports are read by tsx's own esbuild, fail closed", () => {
	const lockPin = (): { tsx: string; esbuild: string } => {
		const tsx = JSON.parse(
			readFileSync(join(CHECKER_ROOT, "node_modules/tsx/package.json"), "utf8"),
		).version as string;
		const lock = parseYaml(
			readFileSync(join(CHECKER_ROOT, "pnpm-lock.yaml"), "utf8"),
		);
		return { tsx, esbuild: lock.snapshots[`tsx@${tsx}`].dependencies.esbuild };
	};

	test("READER the reader is the esbuild pnpm-lock.yaml pins for the installed tsx, inside node_modules", () => {
		const load = loadReader(CHECKER_ROOT);
		expect(load.ok).toBe(true);
		if (!load.ok) return;
		expect(load.reader.version).toBe(lockPin().esbuild);
		const tsxHome = realpathSync(join(CHECKER_ROOT, "node_modules/tsx"));
		expect(
			tsxHome.startsWith(realpathSync(join(CHECKER_ROOT, "node_modules"))),
		).toBe(true);
	});

	/** A toolchain folder for the reader alone: tsx and esbuild stubs (never executed). */
	const toolchain = (o: {
		readonly tsx?: false;
		readonly esbuild?: false | "outside" | string;
		readonly pin?: string | false;
		readonly tsxOutside?: true;
	}): string => {
		const esbuildVersion =
			typeof o.esbuild === "string" && o.esbuild !== "outside"
				? o.esbuild
				: "0.28.2";
		const esbuildFiles = {
			"package.json": JSON.stringify({
				name: "esbuild",
				version: esbuildVersion,
				main: "lib/main.json",
			}),
			// A JSON main: require() parses it and fails without running anything.
			"lib/main.json": "{ this is not JSON",
		};
		const f: Record<string, string> = {
			"src/index.ts": "export const i = 1;\n",
		};
		const tsxHome = o.tsxOutside ? "vendor/tsx" : "node_modules/tsx";
		if (o.tsx !== false) {
			f[`${tsxHome}/package.json`] = JSON.stringify({
				name: "tsx",
				version: "4.23.15",
			});
			if (o.esbuild !== false)
				for (const [k, v] of Object.entries(esbuildFiles))
					f[
						`${o.esbuild === "outside" ? "vendor/esbuild" : `${tsxHome}/node_modules/esbuild`}/${k}`
					] = v;
		}
		return makeProject({
			files: f,
			autoPackages: false,
			lockfileText:
				o.pin === false
					? "lockfileVersion: '9.0'\n"
					: `lockfileVersion: '9.0'\n\nsnapshots:\n\n  tsx@4.23.15:\n    dependencies:\n      esbuild: ${o.pin ?? "0.28.2"}\n`,
			symlinks: {
				...(o.esbuild === "outside"
					? {
							"node_modules/tsx/node_modules/esbuild":
								"../../../vendor/esbuild",
						}
					: {}),
				...(o.tsxOutside ? { "node_modules/tsx": "../vendor/tsx" } : {}),
			},
		});
	};
	const refused = (root: string, why: RegExp) => {
		const v = checkImportBoundaries(root, { toolchainRoot: root });
		expect(v.map((x) => x.rule)).toEqual(["reader-unavailable"]);
		const line = formatViolation(v[0] as Violation);
		expect(line).toMatch(why);
		expect(line).toMatch(/pnpm install/);
	};

	test("READER no tsx: one reader-unavailable violation, never a silent fallback to the lexer", () => {
		refused(toolchain({ tsx: false }), /tsx is not installed/);
	});
	test("READER tsx without its esbuild", () => {
		refused(toolchain({ esbuild: false }), /esbuild cannot be found/);
	});
	test("READER an esbuild that is not the one pnpm-lock.yaml pins for tsx", () => {
		refused(
			toolchain({ esbuild: "0.25.12" }),
			/esbuild is 0\.25\.12, but pnpm-lock\.yaml pins esbuild 0\.28\.2 for tsx@4\.23\.15/,
		);
	});
	test("READER a lockfile that pins no esbuild for tsx", () => {
		refused(toolchain({ pin: false }), /pins no esbuild for tsx@4\.23\.15/);
	});
	test("READER an esbuild whose real path is outside node_modules", () => {
		refused(
			toolchain({ esbuild: "outside" }),
			/esbuild really is .*vendor\/esbuild, outside node_modules/,
		);
	});
	test("READER a tsx whose real path is outside node_modules", () => {
		refused(
			toolchain({ tsxOutside: true }),
			/node_modules\/tsx really is .*vendor\/tsx, outside node_modules/,
		);
	});
	test("READER an esbuild that cannot be loaded", () => {
		refused(toolchain({}), /esbuild cannot be loaded/);
	});

	test("READER the command reads with esbuild and exits by itself (its service is stopped)", async () => {
		const root = makeProject({
			files: {
				...OWNER,
				[A]: `export const m = await import("..${U}owner${U}secret.js");\n`,
			},
		});
		const tsx = join(CHECKER_ROOT, "node_modules/.bin/tsx");
		// A running esbuild service would keep the process alive: it must exit by itself, with no
		// signal, before the test's timeout (the only deadline; no clock is read).
		const r = await runToExit(tsx, [
			join(CHECKER_ROOT, "scripts/check_import_boundaries.ts"),
			root,
		]);
		expect(r.signal).toBeNull();
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/^no-owner-from-public src\/receptionist\/a\.ts/m);
	});
});

describe("BR-1 the slash readings the lexer treated as certain, and the reader that settles them", () => {
	const L: Record<string, string> = {
		"L1 .for() call then division": `const n = Symbol.for("k") / 2; const m = await import("..${U}owner${U}secret.js"); export const z = [n, m].length / 3;\n`,
		"L2 .if() call then division": `const rules = { if: (x: number) => x };\nexport const v = rules.if(4) / 2; export const m = await import("..${U}owner${U}secret.js"); export const w = v / 2;\n`,
		"L3 extends then a regex": `export const A = class extends /'/.constructor {}; import("..${U}owner${U}secret.js"); //'\n`,
		"L4 prefix ++ then a regex": `++/'/.lastIndex; import("..${U}owner${U}secret.js"); //'\n`,
		"L5 prefix ++ then a regex, a static re-export": `++/'/.lastIndex; export * from "..${U}owner${U}secret.js"; //'\n`,
	};
	for (const [name, text] of Object.entries(L)) {
		for (const [mode, options] of [
			["both readers", undefined],
			["esbuild alone", ESBUILD_ONLY],
			["the lexer alone", LEXER_ONLY],
		] as const) {
			test(`BR-1 ${name}: the owner import is seen (${mode})`, () => {
				const v = files({ ...OWNER, [A]: text }, options);
				expect(pairs(v, "no-owner-from-public")).toEqual([HIT]);
				expect(rules(v)).not.toContain("unparseable");
			});
		}
	}
	test("BR-1 a postfix ++ before a slash is still a division (no import is invented)", () => {
		const v = files(
			{
				"src/services/s.ts": `let i = 0;\ni++ / 2;\nexport const s = "/x/";\n`,
			},
			LEXER_ONLY,
		);
		expect(v).toEqual([]);
	});
	test("BR-1 an if statement's own header still ends in a regex reading", () => {
		const v = files(
			{
				...OWNER,
				[A]: `if (1) /'/.test("a"); import("..${U}owner${U}secret.js"); //'\n`,
			},
			LEXER_ONLY,
		);
		expect(pairs(v, "no-owner-from-public")).toEqual([HIT]);
	});
});

describe("BR-2 a development dependency is not importable from src/", () => {
	test("BR-2 tsImport from tsx/esm/api (a dev dependency) is refused", () => {
		const v = run({
			files: {
				"src/services/s.ts": `import { tsImport } from "tsx/esm/api";\nexport const t = tsImport;\n`,
			},
			packages: { tsx: { group: "devDependencies" } },
		});
		expect(pairs(v, "dev-dependency-in-src")).toEqual([
			["src/services/s.ts", "tsx"],
		]);
		expect(rules(v)).toEqual(["dev-dependency-in-src"]);
	});
	test("BR-2 a type-only import of a dev dependency that is not @types is allowed (erased at run time, BR2-7)", () => {
		const v = run({
			files: {
				"src/services/s.ts": `import type { Mock } from "vitest";\nexport type M = Mock;\n`,
			},
			packages: { vitest: { group: "devDependencies" } },
		});
		expect(rules(v)).toEqual([]);
	});
	test("BR-2 near miss: a type-only reference to an @types package is allowed", () => {
		const v = run({
			files: {
				"src/services/s.ts": `/// <reference types="node" />\nexport const s = 1;\n`,
			},
			packages: { "@types/node": { group: "devDependencies" } },
		});
		expect(v).toEqual([]);
	});
});

describe("BR-3 each folder imports only the packages its row of the allow-list names", () => {
	test("BR-3 the allow-list is the one derived from the real tree on 2026-11-16", () => {
		expect(PACKAGE_ALLOW_LIST).toEqual({
			// 2026-11-24: the carrier's socket messages.
			"adapters/carrier": ["zod"],
			// 2026-12-13 (lane quotes, D-166): "Draft it for me", an owner folder.
			"adapters/estimate_drafter": ["@anthropic-ai/sdk"],
			"adapters/eval_models": ["@anthropic-ai/sdk", "zod"],
			"adapters/llm": ["@anthropic-ai/sdk"],
			"adapters/logging": ["pino"],
			"adapters/reply_judge": ["@anthropic-ai/sdk"],
			"adapters/spool": ["zod"],
			"adapters/stock_describer": ["@anthropic-ai/sdk"],
			// 2026-12-12: the terminal QR of pnpm phone:pair.
			cli: ["uqr", "yaml"],
			config: ["yaml", "zod"],
			db: ["@electric-sql/pglite", "drizzle-orm", "pg"],
			domain: ["libphonenumber-js", "yaml", "zod"],
			evals: ["yaml", "zod"],
			"http/admin": ["fastify", "pino", "zod"],
			"http/brain": ["fastify", "pino", "zod"],
			// 2026-11-24: the test phone (pnpm testdrive).
			"http/phone": ["fastify", "zod"],
			// 2026-11-24: the carrier server (pnpm carrier).
			"http/carrier": ["fastify", "pino", "zod"],
			// 2026-11-24: the public website.
			"http/site": ["fastify", "pino", "zod"],
			// 2026-11-24: the owner's own server (src/owner/http).
			"owner/http": ["fastify", "zod"],
			// 2026-12-12: the phone API (src/owner/phone_api).
			"owner/phone_api": ["fastify", "zod"],
			services: ["drizzle-orm", "libphonenumber-js", "zod"],
			simulator: ["yaml", "zod"],
			tools: ["zod"],
			// 2026-11-21, the voice lane: the harness folder, added with its rule (voice-loop-isolated).
			voice_loop: ["zod"],
		});
	});
	test("BR-3 a vendor SDK outside the deny-list, in the receptionist (P16)", () => {
		const v = files({ [A]: `export * from "@google-cloud/speech";\n` });
		expect(pairs(v, "package-not-allowed")).toEqual([
			[A, "@google-cloud/speech"],
		]);
	});
	test("BR-3 a vendor SDK in an adapter whose row does not name it", () => {
		const v = files({
			"src/adapters/messaging/m.ts": `export * from "@anthropic-ai/sdk";\n`,
		});
		expect(rules(v)).toEqual(["package-not-allowed"]);
	});
	test("BR-3 the database driver where it is not used today (services)", () => {
		const v = files({ "src/services/s.ts": `export * from "pg";\n` });
		expect(rules(v)).toEqual(["package-not-allowed"]);
	});
	test("BR-3 a sub-path of an allowed package is allowed; a row covers its sub-folders", () => {
		const v = files({
			"src/db/schema.ts": `export * from "drizzle-orm/pg-core";\n`,
			"src/services/owner/p.ts": `export * from "drizzle-orm";\n`,
			"src/adapters/llm/c.ts": `export * from "@anthropic-ai/sdk";\n`,
		});
		expect(v).toEqual([]);
	});
});

describe("BR-4 code-loading names in any position that is not a plain property read", () => {
	const shapes: Record<string, string> = {
		"C1 destructured eval": `const { eval: run } = globalThis;\nexport const v = run("1+1");\n`,
		"C2 named import of dlopen": `import { dlopen } from "node:process";\nexport const load = dlopen;\n`,
		"C3 destructured constructor": `const { constructor: AsyncFn } = async () => 1;\nexport const f = AsyncFn;\n`,
		"C4 destructured Function": `const { Function: F } = globalThis;\nexport const g = new F("return 1");\n`,
		"C7 destructured process.binding": `const { binding } = process;\nexport const b = binding;\n`,
	};
	for (const [name, text] of Object.entries(shapes))
		test(`BR-4 ${name} is refused in the public closure`, () => {
			const v = files({ [A]: text });
			expect(rules(v)).toContain("public-no-code-loading");
		});
	test("BR-4 L8 a JSX apostrophe cannot hide process.getBuiltinModule (and the word scan names it, BR2-2; a .tsx file is a layout violation, BR3-1)", () => {
		const v = files({
			"src/receptionist/a.tsx": `export const A = () => <p>don't</p>; export const cp = process.getBuiltinModule("node:child_process"); export const B = () => <p>won't</p>;\n`,
		});
		expect(rules(v)).toEqual([
			"non-literal-load",
			"public-no-code-loading",
			"src-layout",
		]);
	});
	test("BR-4 L9 a JSX apostrophe cannot hide .constructor and dlopen", () => {
		const v = files({
			"src/receptionist/a.tsx": `export const A = () => <p>don't</p>; export const F = (async () => 1).constructor; process.dlopen; export const B = () => <p>won't</p>;\n`,
		});
		const found = v
			.filter((x) => x.rule === "public-no-code-loading")
			.map((x) => x.specifier);
		expect(found).toEqual(expect.arrayContaining([".constructor", "dlopen"]));
	});
	test("BR-4 C6 node:test (mock.module loads a module by name) is refused in the public closure", () => {
		const v = files({
			[A]: `import { mock } from "node:test";\nexport const m = mock;\n`,
		});
		expect(v.map((x) => [x.rule, x.imported])).toEqual([
			["public-no-code-loading", "node:test"],
		]);
	});
	test("BR-4 near miss: object keys with literal values and ordinary members are data to the lexer, and words to the esbuild-output scan (BR2-2; .constructor.name is exempt, ruling 1)", () => {
		const tree = {
			[A]: [
				"export const o = { require: 1, eval: 2, import: 3, dlopen: 4 };",
				"export class Q { import(x: number) { return x; } require(y: number) { return y; } }",
				"export const name = new Error('x').constructor.name;",
			].join("\n"),
		};
		expect(files(tree, LEXER_ONLY)).toEqual([]);
		expect(files(tree).map((x) => [x.rule, x.line, x.specifier])).toEqual([
			["public-no-code-loading", 1, "dlopen"],
			["public-no-code-loading", 1, "eval"],
			["public-no-code-loading", 1, "require"],
			["public-no-code-loading", 2, "require"],
		]);
	});
});

describe("BR-5 invariant 1 itself: no closure holds both worlds", () => {
	test("BR-5 R1 a cli command that reaches the brain app through a helper and owner code directly", () => {
		const v = files({
			...OWNER,
			"src/http/brain/app.ts": "export const app = 1;\n",
			"src/cli/wire.ts": `export { app } from "../http/brain/app.js";\n`,
			"src/cli/brain2.ts": `import { app } from "./wire.js";\nimport { s } from "../owner/secret.js";\nexport const x = [app, s];\n`,
		});
		const hit = v.filter((x) => x.rule === "one-world-per-closure");
		expect(hit.map((x) => [x.file, x.imported, x.chain])).toEqual([
			[
				"src/cli/brain2.ts",
				"src/owner/secret.ts",
				["src/cli/brain2.ts", "src/owner/secret.ts"],
			],
		]);
		expect(hit[0]?.detail).toMatch(
			/public code \(src\/cli\/brain2\.ts -> src\/cli\/wire\.ts -> src\/http\/brain\/app\.ts\)/,
		);
	});
	test("BR-5 R2 src/index.ts importing public and owner code", () => {
		const v = files({
			...OWNER,
			"src/receptionist/a.ts": "export const a = 1;\n",
			"src/index.ts": `import { a } from "./receptionist/a.js";\nimport { s } from "./owner/secret.js";\nexport const x = [a, s];\n`,
		});
		expect(pairs(v, "one-world-per-closure")).toEqual([
			["src/index.ts", "src/owner/secret.ts"],
		]);
	});
	test("BR-5 R3 a file directly under src/http importing brain and owner code", () => {
		const v = files({
			...OWNER,
			"src/http/brain/app.ts": "export const app = 1;\n",
			"src/http/server.ts": `import { app } from "./brain/app.js";\nimport { s } from "../owner/secret.js";\nexport const x = [app, s];\n`,
		});
		expect(pairs(v, "one-world-per-closure")).toEqual([
			["src/http/server.ts", "src/owner/secret.ts"],
		]);
	});
	test("BR-5 only the file where the worlds meet is reported, not every importer above it", () => {
		const v = files({
			...OWNER,
			"src/receptionist/a.ts": "export const a = 1;\n",
			"src/http/meet.ts": `import "../receptionist/a.js";\nimport "../owner/secret.js";\n`,
			"src/index.ts": `import "./http/meet.js";\n`,
		});
		expect(pairs(v, "one-world-per-closure")).toEqual([
			["src/http/meet.ts", "src/owner/secret.ts"],
		]);
	});
	test("BR-5 near miss: one command per world", () => {
		const v = files({
			...OWNER,
			"src/receptionist/a.ts": "export const a = 1;\n",
			"src/cli/public_cmd.ts": `import "../receptionist/a.js";\n`,
			"src/cli/owner_cmd.ts": `import "../owner/secret.js";\n`,
		});
		expect(v).toEqual([]);
	});
});

describe("BR-6 HTML-like comments in CommonJS are read as Node reads them", () => {
	const L6 = `const a = 1;\n--> /*\nconst s = require("../owner/secret.cjs");\n// */\nmodule.exports = a;\n`;
	const L7 = `const a = 1; <!-- /*\nconst s = require("../owner/secret.cjs");\n// */\nmodule.exports = a;\n`;
	for (const [name, text] of [
		["L6 -->", L6],
		["L7 <!--", L7],
	] as const)
		for (const [mode, options] of [
			["both readers", undefined],
			["esbuild alone", ESBUILD_ONLY],
		] as const)
			test(`BR-6 ${name} cannot hide a require (${mode})`, () => {
				const v = files(
					{
						"src/owner/secret.cjs": "module.exports = 1;\n",
						"src/receptionist/a.cjs": text,
					},
					options,
				);
				expect(pairs(v, "no-owner-from-public")).toEqual([
					["src/receptionist/a.cjs", "src/owner/secret.cjs"],
				]);
			});
});

describe("BR-7 non-literal loads in expression positions", () => {
	for (const [mode, options] of [
		["both readers", undefined],
		["the lexer alone", LEXER_ONLY],
	] as const) {
		test(`BR-7 L10 t ? 2 * import(name) : 0 (${mode})`, () => {
			const v = files(
				{
					[A]: "export const f = (t: boolean, name: string) => t ? 2 * import(name) : 0;\n",
				},
				options,
			);
			expect(rules(v)).toEqual(["non-literal-load"]);
		});
		test(`BR-7 L11 t ? 2 * require(name) : 0 in .cts (${mode}; a .cts file is a layout violation, BR3-1)`, () => {
			const v = files(
				{
					"src/receptionist/a.cts":
						"export const f = (t: boolean, name: string) => t ? 2 * require(name) : 0;\n",
				},
				options,
			);
			// With esbuild reading, its printed output names require too (BR2-2).
			expect(rules(v)).toEqual(
				options === undefined
					? ["non-literal-load", "public-no-code-loading", "src-layout"]
					: ["non-literal-load", "src-layout"],
			);
		});
	}
	test("BR-7 const { require: load } = module (and the word scan names it, BR2-2; a .cts file is a layout violation, BR3-1)", () => {
		const v = files({
			"src/receptionist/a.cts":
				"const { require: load } = module;\nexport const l = load;\n",
		});
		expect(rules(v)).toEqual([
			"non-literal-load",
			"public-no-code-loading",
			"src-layout",
		]);
	});
	test("BR-7 near miss: a generator method named import is a definition", () => {
		const v = files({
			[A]: "export const o = { *import(x: number) { yield x; } };\n",
		});
		expect(v).toEqual([]);
	});
});

describe("BR-8 ordinary code is not refused, and a refusal names its line and what to do", () => {
	const nonNull = (k: number) =>
		`export function stats(xs: number[], n: number): number[] {\n\tconst out: number[] = [];\n${Array.from({ length: k }, (_, i) => `\tout.push(xs[${i}]! / n);\n`).join("")}\treturn out;\n}\n`;
	const leading = (k: number) =>
		`export function f(a: number, b: number): number[] {\n\treturn [\n${Array.from({ length: k }, () => "\t\ta\n\t\t\t/ b,\n").join("")}\t];\n}\n`;
	const clean: Record<string, Record<string, string>> = {
		"FP2 seven non-null divisions": { "src/domain/a.ts": nonNull(7) },
		"FP3 twelve non-null divisions": { "src/domain/a.ts": nonNull(12) },
		"FP4 seven operator-leading divisions": { "src/domain/a.ts": leading(7) },
		"FP5 a JSX apostrophe": {
			"src/http/admin/v.tsx":
				"export const V = () => <p>Don't worry, we'll call you back.</p>;\n",
		},
		"FP6 two apostrophes on one JSX line": {
			"src/http/admin/v.tsx":
				"export const V = () => <p>It's the owner's call</p>;\n",
		},
		"FP7 a .tsx comment mentioning an import": {
			"src/http/admin/v.tsx": `// We import "x" lazily elsewhere.\nexport const V = () => <p>ok</p>;\n`,
		},
		"FP11 the require.main idiom": {
			"src/cli/x.cjs": "if (require.main === module) { module.exports = 1; }\n",
		},
		"FP13 the bare string evals": {
			"src/services/s.ts": `export const kind = "evals";\nexport const tags = ["evals", "calls"];\n`,
		},
		"FP14 a real import between two JSX apostrophes": {
			"src/http/admin/v.tsx": `export const V = () => <p>Don't</p>;\nimport { y } from "./y.js";\nexport const W = () => <p>won't {y}</p>;\n`,
			"src/http/admin/y.ts": "export const y = 1;\n",
		},
	};
	// BR3-1: only .ts is a source extension under src/, so a .tsx or .cjs fixture is refused by
	// the layout rule alone (one violation per such file) and is otherwise clean.
	const layoutOnly = (f: Record<string, string>) =>
		Object.keys(f)
			.filter((p) => !p.endsWith(".ts"))
			.map((p) => ["src-layout", p]);
	for (const [name, f] of Object.entries(clean))
		test(`BR-8 ${name} is clean${layoutOnly(f).length > 0 ? " but for the layout rule (BR3-1)" : ""}`, () => {
			expect(files(f).map((x) => [x.rule, x.file])).toEqual(layoutOnly(f));
		});
	test("BR-8 FP8 v.constructor === Object in public code is clean to the lexer, and refused by the esbuild-output scan (BR2-2)", () => {
		const tree = {
			[A]: "export const isPlain = (v: object) => v.constructor === Object;\n",
		};
		expect(files(tree, LEXER_ONLY)).toEqual([]);
		expect(files(tree).map((x) => [x.rule, x.line, x.specifier])).toEqual([
			["public-no-code-loading", 1, "constructor"],
		]);
	});
	test("BR-8 near miss: a path built from the bare name evals is still the data folder", () => {
		const v = files({
			"src/services/s.ts": `import { join } from "node:path";\nexport const p = join(process.cwd(), "evals");\n`,
		});
		expect(rules(v)).toEqual(["evals-data-only-in-evals"]);
	});
	test("BR-8 the lexer alone refuses too many readings at the first ambiguous line, saying what to do", () => {
		const v = files({ "src/domain/a.ts": leading(7) }, LEXER_ONLY);
		expect(v.map((x) => [x.rule, x.line])).toEqual([["unparseable", 4]]);
		expect(v[0]?.detail).toMatch(/parentheses/);
	});
	test("BR-8 a syntax error is refused at its line by esbuild, with what to do", () => {
		const v = files({
			"src/services/s.ts": "export const a = 1;\nexport const b = (;\n",
		});
		expect(v.map((x) => [x.rule, x.line])).toEqual([["unparseable", 2]]);
		expect(v[0]?.detail).toMatch(
			/esbuild, the parser tsx runs this code with, cannot parse it: .*; fix the syntax/,
		);
	});
});

describe("BR-9 what cannot be inspected is a violation", () => {
	test("BR-9 a folder that can be read but not searched", () => {
		const v = run({
			files: {
				...OWNER,
				"src/receptionist/sub/a.ts": `export * from "../../owner/secret.js";\n`,
				"src/receptionist/b.ts": "export const b = 1;\n",
			},
			modes: { "src/receptionist/sub": 0o444 },
		});
		expect(pairs(v, "uninspectable")).toEqual([
			["src/receptionist/sub/a.ts", ""],
		]);
	});
	test("BR-9 a named pipe with a source extension", () => {
		const v = run({
			files: { "src/receptionist/b.ts": "export const b = 1;\n" },
			fifos: ["src/receptionist/pipe.ts"],
		});
		expect(v.map((x) => [x.rule, x.file])).toEqual([
			["uninspectable", "src/receptionist/pipe.ts"],
		]);
		expect(v[0]?.detail).toMatch(/named pipe/);
	});
});

describe("BR-10 forbidden names in any letter case", () => {
	for (const path of [
		"src/services/Package.json",
		"src/services/Node_Modules/x.ts",
		"src/services/.NPMRC",
		"src/services/PNPM-Workspace.yaml",
	])
		test(`BR-10 ${path}`, () => {
			const v = files({
				"src/services/s.ts": "export const s = 1;\n",
				[path]: "{}",
			});
			expect(v.map((x) => [x.rule, x.file])).toContainEqual([
				"src-layout",
				path.split("/").slice(0, 3).join("/"),
			]);
		});
});

describe("BR-11 no link: or file: dependency and no node_modules link points into the project", () => {
	test("BR-11 a link: dependency into src/owner is refused even when nothing imports it", () => {
		const v = run({
			files: { ...OWNER, "src/services/s.ts": "export const s = 1;\n" },
			packageJson: { dependencies: { "plugin-b": "link:./src/owner" } },
		});
		expect(v.map((x) => [x.rule, x.file])).toContainEqual([
			"package-untrusted",
			"package.json",
		]);
	});
	test("BR-11 RB-1b a trusted package re-exporting a node_modules link into src/owner", () => {
		const v = run({
			files: { ...OWNER, "src/services/s.ts": `export * from "zod";\n` },
			layout: "hoisted",
			packages: {
				zod: { files: { "index.js": `export * from "plugin-b";\n` } },
			},
			packageJson: {
				dependencies: { zod: "^1.0.0", "plugin-b": "link:./src/owner" },
			},
			symlinks: { "node_modules/plugin-b": "../src/owner" },
		});
		const refusedLinks = v
			.filter((x) => x.rule === "package-untrusted")
			.map((x) => x.file);
		expect(refusedLinks).toEqual(
			expect.arrayContaining(["node_modules/plugin-b", "package.json"]),
		);
	});
	test("BR-11 a link inside pnpm's store that points into the project", () => {
		const v = run({
			files: { ...OWNER, "src/services/s.ts": `export * from "zod";\n` },
			symlinks: {
				"node_modules/.pnpm/zod@1.0.0/node_modules/helper":
					"../../../../src/owner",
			},
		});
		expect(v.map((x) => [x.rule, x.file])).toEqual([
			["package-untrusted", "node_modules/.pnpm/zod@1.0.0/node_modules/helper"],
		]);
	});
	test("BR-11 a file: dependency inside the project is refused", () => {
		const v = run({
			files: {
				"vendor/local/index.js": "export const l = 1;\n",
				"src/services/s.ts": "export const s = 1;\n",
			},
			packageJson: { dependencies: { local: "file:./vendor/local" } },
		});
		expect(v.map((x) => [x.rule, x.file])).toEqual([
			["package-untrusted", "package.json"],
		]);
	});
	test("BR-11 near miss: an ordinary pnpm install links only inside node_modules", () => {
		expect(files({ "src/services/s.ts": `export * from "zod";\n` })).toEqual(
			[],
		);
	});
});

describe("BR-12 the document, a size cap, long chains and the inspection surface", () => {
	test("BR-12 docs/architecture.md names every rule of the table", () => {
		const doc = readFileSync(
			join(CHECKER_ROOT, "docs/architecture.md"),
			"utf8",
		);
		for (const rule of RULES) expect(doc, rule.id).toContain(`[${rule.id}]`);
	});
	test("BR-12 a source file over 2 MB is refused, not read", () => {
		const line =
			'export const a0 = "a string with words import from require";\n';
		const v = files({
			[A]: line.repeat(Math.ceil((2.2 * 1048576) / line.length)),
		});
		expect(v.map((x) => x.rule)).toEqual(["unparseable"]);
		expect(v[0]?.detail).toMatch(
			/2\.2 MB and the check reads source files up to 2 MB; split it/,
		);
	});
	test("BR-12 a long chain is shortened in the output and its length stated", () => {
		const f: Record<string, string> = {
			...OWNER,
			[A]: `export * from "../services/c0.js";\n`,
		};
		for (let i = 0; i < 40; i++)
			f[`src/services/c${i}.ts`] =
				i === 39
					? `export * from "../owner/secret.js";\n`
					: `export * from "./c${i + 1}.js";\n`;
		const v = files(f).filter((x) => x.rule === "no-owner-from-public");
		expect(v).toHaveLength(1);
		expect(v[0]?.chain).toHaveLength(42);
		const line = formatViolation(v[0] as Violation);
		expect(line).toMatch(
			/src\/services\/c4\.ts -> \.\.\. 30 more file\(s\) \.\.\. -> src\/services\/c35\.ts/,
		);
		expect(line).toMatch(/\(a chain of 42 files\)/);
		expect(line.length).toBeLessThan(1000);
	});
	test("BR-12 the public closure does not reach src/http/admin", () => {
		const v = files({
			"src/http/admin/a.ts": "export const a = 1;\n",
			"src/services/s.ts": "export const s = 1;\n",
			[A]: `import "../http/admin/a.js";\n`,
		});
		expect(v.map((x) => [x.rule, x.file, x.imported])).toEqual([
			["public-no-admin", A, "src/http/admin/a.ts"],
		]);
	});
	test("BR-12 near miss: an admin command reaches src/http/admin", () => {
		expect(
			files({
				"src/http/admin/a.ts": "export const a = 1;\n",
				"src/cli/admin.ts": `import "../http/admin/a.js";\n`,
			}),
		).toEqual([]);
	});
});

describe("MS the mutation survivors of the review, each now killed by a test", () => {
	test("MS-1 an `of` used as a name: the lexer tries the division reading (lexer alone)", () => {
		const v = files(
			{
				...OWNER,
				[A]: `const of = 4; export const z = of / 2; import("../owner/secret.js"); // /\n`,
			},
			LEXER_ONLY,
		);
		expect(pairs(v, "no-owner-from-public")).toEqual([HIT]);
		expect(rules(v)).not.toContain("unparseable");
	});
	test("MS-2 a NUL byte is refused at its line", () => {
		const v = files({
			"src/services/s.ts": "export const a = 1;\n// \u0000\n",
		});
		expect(v.map((x) => [x.rule, x.line])).toEqual([["unparseable", 2]]);
		expect(v[0]?.detail).toMatch(/NUL byte/);
	});
	test("MS-3 a hashbang line is skipped, and the import after it is seen (lexer alone)", () => {
		const v = files(
			{ ...OWNER, [A]: `#!/usr/bin/env node\nimport "../owner/secret.js";\n` },
			LEXER_ONLY,
		);
		expect(pairs(v, "no-owner-from-public")).toEqual([HIT]);
		expect(rules(v)).toEqual(["no-owner-from-public"]);
	});
	test("MS-4 a bare specifier resolved under tsconfig baseUrl", () => {
		const v = run({
			files: {
				...OWNER,
				"tsconfig.json": `{ "compilerOptions": { "baseUrl": "./src" } }`,
				[A]: `import "owner/secret.js";\n`,
			},
			autoPackages: false,
		});
		expect(pairs(v, "no-owner-from-public")).toEqual([HIT]);
	});
	test("MS-5 module.require taken as a value (and a .cts file is a layout violation, BR3-1)", () => {
		const v = files({
			"src/services/s.cts": "const r = module.require;\nexport = r;\n",
		});
		expect(v.map((x) => [x.rule, x.specifier])).toEqual([
			["src-layout", ""],
			["non-literal-load", "module.require"],
		]);
	});
	test("MS-6 process.binding in the public closure", () => {
		const v = files({ [A]: `export const b = process.binding("fs");\n` });
		expect(v.map((x) => [x.rule, x.specifier])).toEqual([
			["public-no-code-loading", "process.binding"],
		]);
	});
	test("MS-7 the cross-check's require pattern refuses a require hidden by JSX text (lexer alone; a .tsx file is a layout violation, BR3-1)", () => {
		const v = files(
			{
				...OWNER,
				"src/receptionist/a.tsx": `export const A = () => <p>don't</p>; const s = require("../owner/secret.js"); export const B = () => <p>won't</p>;\n`,
			},
			LEXER_ONLY,
		);
		expect(v.map((x) => x.rule)).toEqual(["src-layout", "unparseable"]);
		expect(v[1]?.detail).toMatch(/plain-text scan reads "require/);
	});
	test("MS-8 .jsx files are cross-checked too (lexer alone; a .jsx file is a layout violation, BR3-1)", () => {
		const v = files(
			{
				...OWNER,
				"src/receptionist/a.jsx": `export const A = () => <p>don't</p>; import "../owner/secret.js"; export const B = () => <p>won't</p>;\n`,
			},
			LEXER_ONLY,
		);
		expect(v.map((x) => x.rule)).toEqual(["src-layout", "unparseable"]);
	});
	test("MS-9 a lockfile specifier that is not the package.json range", () => {
		const v = run({
			files: { "src/services/s.ts": `export * from "zod";\n` },
			packages: { zod: { lockSpecifier: "^0.9.0" } },
		});
		expect(v.map((x) => x.rule)).toEqual(["package-untrusted"]);
		expect(v[0]?.detail).toMatch(
			/pnpm-lock\.yaml has "\^0\.9\.0" where package\.json has "\^1\.0\.0"/,
		);
	});
	test("MS-10 a lockfile resolution to a tarball URL, even with an integrity hash", () => {
		const v = run({
			files: { "src/services/s.ts": `export * from "zod";\n` },
			packages: {
				zod: {
					lockResolution: `{integrity: sha512-${"A".repeat(86)}==, tarball: 'https://example.invalid/zod.tgz'}`,
				},
			},
		});
		expect(v.map((x) => x.rule)).toEqual(["package-untrusted"]);
		expect(v[0]?.detail).toMatch(
			/does not pin zod@1\.0\.0 to a registry tarball/,
		);
	});
});
