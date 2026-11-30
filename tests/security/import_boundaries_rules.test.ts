// BC-9: the rules live in one declarative table, and every rule has a fixture that violates
// only that rule (and is caught) and a near-miss fixture that is allowed. Fixtures are small
// inert text trees; nothing is executed.
import { afterEach, describe, expect, test } from "vitest";
import {
	type CheckOptions,
	checkImportBoundaries,
	RULES,
} from "../../scripts/check_import_boundaries.js";
import { EVALS_CLIS, ruleById } from "../../scripts/import_boundaries/rules.js";
import {
	makeProject,
	type ProjectSpec,
	removeProjects,
} from "../support/boundary_project.js";

afterEach(removeProjects);

const one = (path: string, content: string): ProjectSpec => ({
	files: { [path]: content },
});
const SECRET = { "src/owner/secret.ts": "export const secret = 1;\n" };

const FIXTURES: Record<
	string,
	{
		readonly violation: ProjectSpec;
		readonly nearMiss: ProjectSpec;
		/** Options for the violation's check, given its project root. */
		readonly options?: (root: string) => CheckOptions;
	}
> = {
	"domain-pure": {
		violation: one("src/domain/x.ts", `import "node:fs";\n`),
		nearMiss: {
			files: {
				"src/domain/x.ts": `import { z } from "zod";\nimport "./y.js";\nexport const x = z;\n`,
				"src/domain/y.ts": "export const y = 1;\n",
			},
		},
	},
	"services-layer": {
		violation: {
			files: {
				"src/tools/t.ts": "export const t = 1;\n",
				"src/services/s.ts": `import "../tools/t.js";\n`,
			},
		},
		nearMiss: {
			files: {
				"src/domain/d.ts": "export const d = 1;\n",
				"src/services/s.ts": `import "../domain/d.js";\n`,
			},
		},
	},
	"tools-layer": {
		violation: {
			files: {
				"src/db/client.ts": "export const c = 1;\n",
				"src/tools/public/p.ts": `import "../../db/client.js";\n`,
			},
		},
		nearMiss: {
			files: {
				"src/services/s.ts": "export const s = 1;\n",
				"src/tools/public/p.ts": `import "../../services/s.js";\n`,
			},
		},
	},
	"http-admin-layer": {
		violation: {
			files: {
				"src/db/schema.ts": "export const s = 1;\n",
				"src/http/admin/a.ts": `import "../../db/schema.js";\n`,
			},
		},
		nearMiss: {
			files: {
				"src/services/s.ts": "export const s = 1;\n",
				"src/http/admin/a.ts": `import "../../services/s.js";\n`,
			},
		},
	},
	"http-brain-layer": {
		violation: {
			files: {
				"src/db/schema.ts": "export const s = 1;\n",
				"src/http/brain/a.ts": `import "../../db/schema.js";\n`,
			},
		},
		nearMiss: {
			files: {
				"src/receptionist/r.ts": "export const r = 1;\n",
				"src/http/brain/a.ts": `import "../../receptionist/r.js";\n`,
			},
		},
	},
	"http-phone-layer": {
		violation: {
			files: {
				"src/receptionist/r.ts": "export const r = 1;\n",
				"src/http/phone/a.ts": `import "../../receptionist/r.js";\n`,
			},
		},
		nearMiss: {
			files: {
				"src/services/s.ts": "export const s = 1;\n",
				"src/http/phone/a.ts": `import "../../services/s.js";\n`,
			},
		},
	},
	"http-carrier-layer": {
		violation: {
			files: {
				"src/receptionist/r.ts": "export const r = 1;\n",
				"src/http/carrier/a.ts": `import "../../receptionist/r.js";\n`,
			},
		},
		nearMiss: {
			files: {
				"src/services/s.ts": "export const s = 1;\n",
				"src/adapters/carrier/port.ts": "export type C = 1;\n",
				"src/http/carrier/a.ts": `import "../../services/s.js";\nimport type { C } from "../../adapters/carrier/port.js";\nexport type D = C;\n`,
			},
		},
	},
	"http-site-layer": {
		violation: {
			files: {
				"src/receptionist/r.ts": "export const r = 1;\n",
				"src/http/site/a.ts": `import "../../receptionist/r.js";\n`,
			},
		},
		nearMiss: {
			files: {
				"src/services/s.ts": "export const s = 1;\n",
				"src/http/shared/h.ts": "export const h = 1;\n",
				"src/http/site/a.ts": `import "../../services/s.js";\nimport "../shared/h.js";\n`,
			},
		},
	},
	"http-shared-layer": {
		violation: {
			files: {
				"src/services/s.ts": "export const s = 1;\n",
				"src/http/shared/h.ts": `import "../../services/s.js";\n`,
			},
		},
		nearMiss: {
			files: {
				"src/adapters/clock/port.ts": "export type C = 1;\n",
				"src/http/shared/h.ts": `import type { C } from "../../adapters/clock/port.js";\nexport type H = C;\n`,
			},
		},
	},
	"owner-services-only": {
		violation: {
			files: {
				"src/services/owner/p.ts": "export const p = 1;\n",
				"src/services/x.ts": `import "./owner/p.js";\n`,
			},
		},
		nearMiss: {
			files: {
				"src/services/owner/p.ts": "export const p = 1;\n",
				"src/cli/activate.ts": `import "../services/owner/p.js";\n`,
			},
		},
	},
	"vendor-sdk-only-in-adapters": {
		violation: one("src/services/s.ts", `import "twilio";\n`),
		nearMiss: one("src/adapters/llm/t.ts", `import "@anthropic-ai/sdk";\n`),
	},
	"package-not-allowed": {
		violation: one("src/receptionist/r.ts", `import "zod";\n`),
		nearMiss: one("src/tools/public/t.ts", `import "zod";\n`),
	},
	"dev-dependency-in-src": {
		violation: {
			files: { "src/services/s.ts": `import "zod";\n` },
			packages: { zod: { group: "devDependencies" } },
		},
		nearMiss: {
			files: { "src/services/s.ts": `import "zod";\n` },
			packages: { zod: { group: "dependencies" } },
		},
	},
	"one-world-per-closure": {
		violation: {
			files: {
				...SECRET,
				"src/receptionist/r.ts": "export const r = 1;\n",
				"src/index.ts": `import "./receptionist/r.js";\nimport "./owner/secret.js";\n`,
			},
		},
		nearMiss: {
			files: {
				...SECRET,
				"src/receptionist/r.ts": "export const r = 1;\n",
				"src/cli/pub.ts": `import "../receptionist/r.js";\n`,
				"src/cli/own.ts": `import "../owner/secret.js";\n`,
			},
		},
	},
	"public-no-admin": {
		violation: {
			files: {
				"src/http/admin/a.ts": "export const a = 1;\n",
				"src/receptionist/r.ts": `import "../http/admin/a.js";\n`,
			},
		},
		nearMiss: {
			files: {
				"src/http/admin/a.ts": "export const a = 1;\n",
				"src/cli/admin.ts": `import "../http/admin/a.js";\n`,
			},
		},
	},
	uninspectable: {
		violation: {
			files: {
				"src/services/sub/a.ts": "export const a = 1;\n",
				"src/services/s.ts": "export const s = 1;\n",
			},
			modes: { "src/services/sub": 0o444 },
		},
		nearMiss: {
			files: {
				"src/services/sub/a.ts": "export const a = 1;\n",
				"src/services/s.ts": "export const s = 1;\n",
			},
			modes: { "src/services/sub": 0o755 },
		},
	},
	"reader-unavailable": {
		// The fixture project is its own toolchain root and has no tsx: the reader cannot start.
		violation: one("src/services/s.ts", "export const s = 1;\n"),
		options: (root) => ({ toolchainRoot: root }),
		nearMiss: one("src/services/s.ts", "export const s = 1;\n"),
	},
	"printed-scan-exception": {
		// The table's entry for src/cli/eval_live.ts, whose file no longer has the word: stale.
		violation: {
			files: {
				"src/receptionist/r.ts": "export const r = 1;\n",
				"src/cli/eval_live.ts": `import { r } from "../receptionist/r.js";\nexport const m = \`live \${r}\`;\n`,
			},
		},
		nearMiss: {
			files: {
				"src/receptionist/r.ts": "export const r = 1;\n",
				"src/cli/eval_live.ts": `import { r } from "../receptionist/r.js";\nexport const m = \`eval:live: \${r}\`;\n`,
			},
		},
	},
	"db-packages-only-in-db-and-services": {
		violation: one("src/http/h.ts", `import "pg";\n`),
		nearMiss: one("src/db/c.ts", `import "pg";\n`),
	},
	"no-owner-from-public": {
		violation: {
			files: {
				...SECRET,
				"src/receptionist/r.ts": `import "../owner/secret.js";\n`,
			},
		},
		nearMiss: {
			files: {
				...SECRET,
				"src/owner/a.ts": `import "./secret.js";\n`,
				"src/cli/owner_cli.ts": `import "../owner/a.js";\n`,
			},
		},
	},
	"public-no-code-loading": {
		violation: one("src/receptionist/r.ts", `import "node:vm";\n`),
		nearMiss: one("src/cli/c.ts", `import "node:vm";\n`),
	},
	"evals-no-owner": {
		violation: {
			files: { ...SECRET, "src/evals/a.ts": `import "../owner/secret.js";\n` },
		},
		nearMiss: {
			files: {
				"src/domain/d.ts": "export const d = 1;\n",
				"src/evals/a.ts": `import "../domain/d.js";\n`,
			},
		},
	},
	"evals-only-from-eval-cli": {
		violation: {
			files: {
				"src/evals/h.ts": "export const h = 1;\n",
				"src/cli/other.ts": `import "../evals/h.js";\n`,
			},
		},
		nearMiss: {
			files: {
				"src/evals/h.ts": "export const h = 1;\n",
				"src/cli/eval_callers.ts": `import "../evals/h.js";\n`,
			},
		},
	},
	"evals-data-only-in-evals": {
		violation: one(
			"src/services/s.ts",
			`export const u = new URL("../../evals/x.yaml", import.meta.url);\n`,
		),
		nearMiss: one(
			"src/evals/s.ts",
			`export const u = new URL("../../evals/x.yaml", import.meta.url);\n`,
		),
	},
	"voice-loop-isolated": {
		violation: {
			files: {
				"src/voice_loop/v.ts": "export const v = 1;\n",
				"src/cli/other.ts": `import "../voice_loop/v.js";\n`,
			},
		},
		nearMiss: {
			files: {
				"src/voice_loop/v.ts": `import "./w.js";\nexport const v = 1;\n`,
				"src/voice_loop/w.ts": "export const w = 1;\n",
				"src/cli/voice_loop.ts": `import "../voice_loop/v.js";\n`,
			},
		},
	},
	"non-literal-load": {
		violation: one("src/services/s.ts", `const n = "x";\nawait import(n);\n`),
		nearMiss: {
			files: {
				"src/services/t.ts": "export const t = 1;\n",
				"src/services/s.ts": `await import("./t.js");\n`,
			},
		},
	},
	unresolved: {
		violation: one("src/services/s.ts", `import "./missing.js";\n`),
		nearMiss: {
			files: {
				"src/services/t.ts": "export const t = 1;\n",
				"src/services/s.ts": `import "./t.js";\n`,
			},
		},
	},
	unparseable: {
		violation: one("src/services/s.ts", `const s = "abc\n`),
		nearMiss: one("src/services/s.ts", `const s = "abc";\nexport { s };\n`),
	},
	"package-untrusted": {
		violation: {
			files: { "src/services/s.ts": `import "zod";\n` },
			packages: { zod: { undeclared: true } },
		},
		nearMiss: one("src/services/s.ts", `import "zod";\n`),
	},
	"src-file-type": {
		violation: {
			files: {
				"src/services/notes.txt": "hello\n",
				"src/services/s.ts": "export const s = 1;\n",
			},
		},
		nearMiss: {
			files: {
				"src/db/migrations/0000_init.sql": "select 1;\n",
				"src/db/client.ts": "export const c = 1;\n",
			},
		},
	},
	"src-layout": {
		violation: one("src/voice/a.ts", "export const a = 1;\n"),
		nearMiss: one("src/services/a.ts", "export const a = 1;\n"),
	},
	"import-leaves-src": {
		violation: {
			files: {
				"lib/x.ts": "export const x = 1;\n",
				"src/receptionist/r.ts": `import "../../lib/x.js";\n`,
			},
		},
		nearMiss: {
			files: {
				"src/services/s.ts": "export const s = 1;\n",
				"src/receptionist/r.ts": `import "../services/s.js";\n`,
			},
		},
	},
	"no-source": {
		violation: one("README.md", "no source here\n"),
		nearMiss: one("src/index.ts", "export const ready = true;\n"),
	},
};

describe("BC-9 the rule table", () => {
	test("BC-9 every rule has an id, the invariant it enforces, a summary and a remedy; ids are unique", () => {
		const ids = RULES.map((r) => r.id);
		expect(new Set(ids).size).toBe(ids.length);
		for (const rule of RULES) {
			expect(rule.id).toMatch(/^[a-z][a-z0-9-]+$/);
			expect(rule.invariant.length).toBeGreaterThan(0);
			expect(rule.summary.length).toBeGreaterThan(10);
			expect(rule.remedy.length).toBeGreaterThan(10);
		}
	});

	test("BC-9 evals-only-from-eval-cli: its summary names every command in EVALS_CLIS", () => {
		const summary = ruleById("evals-only-from-eval-cli").summary;
		expect(EVALS_CLIS.length).toBeGreaterThan(0);
		for (const cli of EVALS_CLIS) expect(summary, cli).toContain(`src/${cli}`);
	});

	test("BC-9 every rule in the table has fixtures, and every fixture names a rule in the table", () => {
		expect(Object.keys(FIXTURES).sort()).toEqual(RULES.map((r) => r.id).sort());
	});

	for (const id of Object.keys(FIXTURES).sort()) {
		const fixture = FIXTURES[id] as (typeof FIXTURES)[string];
		test(`BC-9 ${id}: a fixture that violates only this rule is caught`, () => {
			const root = makeProject(fixture.violation);
			const v = checkImportBoundaries(root, fixture.options?.(root));
			expect([...new Set(v.map((x) => x.rule))]).toEqual([id]);
		});
		test(`BC-9 ${id}: the near-miss fixture is allowed`, () => {
			expect(checkImportBoundaries(makeProject(fixture.nearMiss))).toEqual([]);
		});
	}
});
