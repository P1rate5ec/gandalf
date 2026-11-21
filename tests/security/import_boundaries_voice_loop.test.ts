// The voice harness folder (src/voice_loop) in the import-boundary check: it is in the layout, it
// imports nothing of the project but itself, only its own command imports it, and it may use
// zod and no other package. Fixtures are small inert text trees; nothing is executed.
import { afterEach, describe, expect, test } from "vitest";
import {
	checkImportBoundaries,
	type Violation,
} from "../../scripts/check_import_boundaries.js";
import {
	LAYOUT,
	PACKAGE_ALLOW_LIST,
	PUBLIC_FOLDERS,
	ruleById,
	VOICE_LOOP_CLI,
	VOICE_LOOP_FOLDER,
} from "../../scripts/import_boundaries/rules.js";
import { makeProject, removeProjects } from "../support/boundary_project.js";

afterEach(removeProjects);

const files = (f: Record<string, string>): Violation[] =>
	checkImportBoundaries(makeProject({ files: f }));
const pairs = (v: readonly Violation[], rule: string) =>
	v.filter((x) => x.rule === rule).map((x) => [x.file, x.imported]);
const rules = (v: readonly Violation[]): string[] => [
	...new Set(v.map((x) => x.rule)),
];

const RULE = "voice-loop-isolated";
const V = "src/voice_loop/v.ts";
const LEAF = "export const x = 1;\n";

describe("the voice harness folder", () => {
	test("the table: the folder is in the layout, is not a public folder, has one command, and may import zod only", () => {
		expect(VOICE_LOOP_FOLDER).toBe("voice_loop");
		expect(VOICE_LOOP_CLI).toBe("cli/voice_loop.ts");
		expect(LAYOUT.topFolders).toContain("voice_loop");
		expect(PUBLIC_FOLDERS).not.toContain("voice_loop");
		expect(PACKAGE_ALLOW_LIST.voice_loop).toEqual(["zod"]);
		expect(ruleById(RULE).invariant).toMatch(/1/);
	});

	test("a file in src/voice_loop is not a layout finding", () => {
		expect(files({ [V]: LEAF })).toEqual([]);
	});

	test("src/voice_loop may import itself, zod and Node built-ins", () => {
		expect(
			files({
				[V]: `import { z } from "zod";\nimport "node:fs";\nimport "./w.js";\nimport "./scripts/s.js";\nexport const v = z;\n`,
				"src/voice_loop/w.ts": LEAF,
				"src/voice_loop/scripts/s.ts": LEAF,
			}),
		).toEqual([]);
	});

	test("src/voice_loop imports no other folder of the project: not the brain, the receptionist, the domain, the evals or a service", () => {
		const targets = {
			"src/http/brain/b.ts": LEAF,
			"src/receptionist/r.ts": LEAF,
			"src/domain/d.ts": LEAF,
			"src/services/s.ts": LEAF,
			"src/config/c.ts": LEAF,
			"src/adapters/llm/port.ts": LEAF,
			"src/cli/voice_loop.ts": LEAF,
		};
		const v = files({
			...targets,
			[V]: `${Object.keys(targets)
				.map((path) => `import "../${path.slice(4, -3)}.js";`)
				.join("\n")}\nexport const v = 1;\n`,
		});
		expect(pairs(v, RULE).sort()).toEqual(
			Object.keys(targets)
				.map((path) => [V, path])
				.sort(),
		);
	});

	test("src/voice_loop may not import the evaluation harness's seeded random (both rules speak)", () => {
		const v = files({
			"src/evals/seeded_random.ts": LEAF,
			[V]: `import "../evals/seeded_random.js";\nexport const v = 1;\n`,
		});
		expect(rules(v).sort()).toEqual(["evals-only-from-eval-cli", RULE].sort());
	});

	test("only src/cli/voice_loop.ts imports src/voice_loop: not another command, the domain, the receptionist, the brain or a service", () => {
		const importer = `import "../voice_loop/v.js";\nexport const i = 1;\n`;
		const deep = `import "../../voice_loop/v.js";\nexport const i = 1;\n`;
		const v = files({
			[V]: LEAF,
			"src/cli/voice_loop.ts": importer,
			"src/cli/other.ts": importer,
			"src/domain/d.ts": importer,
			"src/receptionist/r.ts": importer,
			"src/services/s.ts": importer,
			"src/simulator/s.ts": importer,
			"src/http/brain/b.ts": deep,
			"src/tools/public/t.ts": deep,
		});
		expect(pairs(v, RULE).sort()).toEqual(
			[
				"src/cli/other.ts",
				"src/domain/d.ts",
				"src/http/brain/b.ts",
				"src/receptionist/r.ts",
				"src/services/s.ts",
				"src/simulator/s.ts",
				"src/tools/public/t.ts",
			].map((file) => [file, V]),
		);
		// The domain's own rule speaks too: domain code never imports the harness.
		expect(pairs(v, "domain-pure")).toEqual([["src/domain/d.ts", V]]);
	});

	test("src/voice_loop imports no package but zod: no HTTP framework, no vendor SDK, no database driver", () => {
		for (const [name, rule] of [
			["fastify", "package-not-allowed"],
			["yaml", "package-not-allowed"],
			["@anthropic-ai/sdk", "vendor-sdk-only-in-adapters"],
			["twilio", "vendor-sdk-only-in-adapters"],
			["pg", "db-packages-only-in-db-and-services"],
		] as const) {
			const v = files({ [V]: `export * from "${name}";\n` });
			expect(pairs(v, rule), name).toEqual([[V, name]]);
		}
	});

	test("the command that imports src/voice_loop does not become a public entrypoint by doing so, and still may not reach owner code", () => {
		const v = files({
			[V]: LEAF,
			"src/owner/secret.ts": LEAF,
			"src/receptionist/r.ts": LEAF,
			"src/cli/voice_loop.ts": `import "../voice_loop/v.js";\nimport "../receptionist/r.js";\nimport "../owner/secret.js";\nexport const c = 1;\n`,
		});
		expect(rules(v)).toContain("no-owner-from-public");
	});
});
