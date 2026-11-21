// Wave 3, task 2a, fix round 2 (review T2A-12). The rule brain-app-only-from-brain-cli has two
// halves: only src/cli/brain_server.ts imports the brain app, and NO file under src/ imports
// src/cli/brain_server.ts, so the app cannot be reached through the one file the first half
// allows (an alias or a re-export there, imported by a second command). The first half's fixture
// is in import_boundaries_rules.test.ts; the second half's fixtures are here, because that
// table holds one fixture per rule id. Fixtures are small inert text trees; nothing is executed.
import { afterEach, describe, expect, test } from "vitest";
import { checkImportBoundaries } from "../../scripts/check_import_boundaries.js";
import {
	makeProject,
	type ProjectSpec,
	removeProjects,
} from "../support/boundary_project.js";

afterEach(removeProjects);

const RULE = "brain-app-only-from-brain-cli";
const APP = { "src/http/brain/app.ts": "export const buildBrainApp = 1;\n" };
const ENTRY = `import { buildBrainApp } from "../http/brain/app.js";\n`;

const refusedPairs = (spec: ProjectSpec): string[] =>
	checkImportBoundaries(makeProject(spec))
		.filter((v) => v.rule === RULE)
		.map((v) => `${v.file} -> ${v.imported}`)
		.sort();

describe("W3 2a T2A-12: nothing under src/ imports the brain's entry file", () => {
	test("an alias exported by the entry and imported by a second command is refused", () => {
		const violations = checkImportBoundaries(
			makeProject({
				files: {
					...APP,
					"src/cli/brain_server.ts": `${ENTRY}export const callApp = buildBrainApp;\n`,
					"src/cli/second_brain.ts": `import { callApp } from "./brain_server.js";\nexport const a = callApp;\n`,
				},
			}),
		);
		expect([...new Set(violations.map((v) => v.rule))]).toEqual([RULE]);
		expect(violations.map((v) => v.file)).toEqual(["src/cli/second_brain.ts"]);
	});

	test("a re-export, a type-only import, a dynamic import and an import of an unrelated export are all refused", () => {
		expect(
			refusedPairs({
				files: {
					...APP,
					"src/cli/brain_server.ts": `${ENTRY}export { buildBrainApp } from "../http/brain/app.js";\nexport const other = 1;\nexport type T = typeof buildBrainApp;\n`,
					"src/cli/a_reexport.ts": `export { buildBrainApp } from "./brain_server.js";\n`,
					"src/cli/b_type.ts": `import type { T } from "./brain_server.js";\nexport type U = T;\n`,
					"src/cli/c_dynamic.ts": `export const load = () => import("./brain_server.js");\n`,
					"src/cli/d_other.ts": `import { other } from "./brain_server.js";\nexport const o = other;\n`,
					"src/services/e_service.ts": `import "../cli/brain_server.js";\n`,
				},
			}),
		).toEqual([
			"src/cli/a_reexport.ts -> src/cli/brain_server.ts",
			"src/cli/b_type.ts -> src/cli/brain_server.ts",
			"src/cli/c_dynamic.ts -> src/cli/brain_server.ts",
			"src/cli/d_other.ts -> src/cli/brain_server.ts",
			"src/services/e_service.ts -> src/cli/brain_server.ts",
		]);
	});

	test("near miss: the entry imports the app and its own helpers, and another command imports those helpers", () => {
		expect(
			checkImportBoundaries(
				makeProject({
					files: {
						...APP,
						"src/cli/emergency_lexicon.ts": "export const lexicon = 1;\n",
						"src/cli/brain_server.ts": `${ENTRY}import { lexicon } from "./emergency_lexicon.js";\nexport const a = [buildBrainApp, lexicon];\n`,
						"src/cli/chat.ts": `import { lexicon } from "./emergency_lexicon.js";\nexport const c = lexicon;\n`,
					},
				}),
			),
		).toEqual([]);
	});

	test("the real entry exports nothing that carries the app builder", async () => {
		// Whatever the entry exports is also held out of reach of src/ by the rule above; this pins
		// the list, so an export that hands the builder on is a change somebody has to look at.
		const entry = await import("../../src/cli/brain_server.js");
		expect(Object.keys(entry).sort()).toEqual([
			"brainStartupProblem",
			"refuseSchedulingNotReady",
		]);
		const { buildBrainApp } = await import("../../src/http/brain/app.js");
		for (const value of Object.values(entry))
			expect(value).not.toBe(buildBrainApp);
	});
});
