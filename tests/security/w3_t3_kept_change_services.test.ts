// Wave 3 tasks 3a/3b security review, finding T3-9 (Low). "The kept change services are unreachable
// from a call" was pinned only by a text search of two folders. The kept `cancelAppointment` and
// `rescheduleAppointment` (and the caller-ID ownership read only they use) now live in a module of
// their own, src/services/appointment_changes_kept.ts, and the import-boundary rule
// `public-no-kept-change-services` refuses any chain of imports from a public root (receptionist,
// tools/public and the registry they import, http/brain, simulator, a command that imports one of
// them) to that module: a service a tool calls, a namespace import and a re-export included.
// The rule's one-violation fixture is in import_boundaries_rules.test.ts (one per rule id).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { checkImportBoundaries } from "../../scripts/check_import_boundaries.js";
import {
	makeProject,
	type ProjectSpec,
	removeProjects,
} from "../support/boundary_project.js";

afterEach(removeProjects);

const RULE = "public-no-kept-change-services";
const KEPT = {
	"src/services/appointment_changes_kept.ts":
		"export const cancelAppointment = 1;\nexport const rescheduleAppointment = 2;\n",
};

const refused = (spec: ProjectSpec): string[] =>
	checkImportBoundaries(makeProject(spec))
		.filter((v) => v.rule === RULE)
		.map((v) => v.file)
		.sort();

const rulesOf = (spec: ProjectSpec): string[] => [
	...new Set(checkImportBoundaries(makeProject(spec)).map((v) => v.rule)),
];

describe("T3-9: nothing a call reaches imports the kept change services", () => {
	// Kills: a rule that reads only the public folders' own imports (the review's first gap).
	test("a service that a public tool calls, importing the kept module, is refused", () => {
		const spec = {
			files: {
				...KEPT,
				"src/services/helper.ts": `import { cancelAppointment } from "./appointment_changes_kept.js";\nexport const h = cancelAppointment;\n`,
				"src/tools/public/p.ts": `import { h } from "../../services/helper.js";\nexport const p = h;\n`,
			},
		};
		expect(rulesOf(spec)).toEqual([RULE]);
		expect(refused(spec)).toEqual(["src/services/helper.ts"]);
	});

	// Kills: a rule keyed on the imported names (the review's second and third gaps).
	test("a namespace import, a re-export and a type-only import from public files are refused", () => {
		expect(
			refused({
				files: {
					...KEPT,
					"src/receptionist/a.ts": `import * as c from "../services/appointment_changes_kept.js";\nexport const a = c;\n`,
					"src/http/brain/b.ts": `export { rescheduleAppointment as r } from "../../services/appointment_changes_kept.js";\n`,
					"src/tools/public/c.ts": `import type { cancelAppointment } from "../../services/appointment_changes_kept.js";\nexport type C = typeof cancelAppointment;\n`,
				},
			}),
		).toEqual([
			"src/http/brain/b.ts",
			"src/receptionist/a.ts",
			"src/tools/public/c.ts",
		]);
	});

	// Kills: the registry left out (it is not in a public folder, but every public tool imports it).
	test("the registry importing the kept module is refused once a public tool imports the registry", () => {
		expect(
			refused({
				files: {
					...KEPT,
					"src/tools/registry.ts": `import "../services/appointment_changes_kept.js";\nexport const r = 1;\n`,
					"src/tools/public/p.ts": `import { r } from "../registry.js";\nexport const p = r;\n`,
				},
			}),
		).toEqual(["src/tools/registry.ts"]);
	});

	// Kills: a rule so wide that the kept module could not be used by the owner's later phase.
	test("a command or a service that no public root reaches may import it", () => {
		expect(
			checkImportBoundaries(
				makeProject({
					files: {
						...KEPT,
						"src/services/back_office.ts": `import { cancelAppointment } from "./appointment_changes_kept.js";\nexport const b = cancelAppointment;\n`,
						"src/cli/back_office.ts": `import { b } from "../services/back_office.js";\nexport const c = b;\n`,
					},
				}),
			),
		).toEqual([]);
	});
});

describe("T3-9: the real tree", () => {
	const SRC = fileURLToPath(new URL("../../src/", import.meta.url));
	const read = (path: string) => readFileSync(`${SRC}${path}`, "utf8");

	// Kills: the kept functions left in the module the public tools import.
	test("the kept services are in their own module, and the tools' module no longer has them", () => {
		const kept = read("services/appointment_changes_kept.ts");
		expect(kept).toMatch(/export async function cancelAppointment\b/);
		expect(kept).toMatch(/export async function rescheduleAppointment\b/);
		expect(kept).toMatch(/function callerOwnsContact\b/);
		const tools = read("services/appointment_changes.ts");
		expect(tools).not.toMatch(/\bcancelAppointment\b/);
		expect(tools).not.toMatch(/\brescheduleAppointment\b/);
		expect(tools).not.toMatch(/\bcallerOwnsContact\b|\bloadOwned\b/);
		expect(tools).toMatch(/export async function recordChangeRequest\b/);
	});

	// Kills: a real file under a public root that reaches the kept module.
	test("the repository's own tree has no finding of the rule", () => {
		const root = fileURLToPath(new URL("../../", import.meta.url));
		expect(checkImportBoundaries(root).filter((v) => v.rule === RULE)).toEqual(
			[],
		);
	});
});
