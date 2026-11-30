// FROZEN (plan 2026-11-30 owner phone app, Task 5; RED written by the test author). Implementers
// may not edit this file. The phone server's folder (src/owner/phone) is owner world (invariant 1,
// D-140): no public file reaches it by any chain, and it may use Fastify and zod as the owner's own
// server does (src/owner/http). Fixtures are small inert text trees; nothing in them is executed.
import { afterEach, describe, expect, test } from "vitest";
import {
	checkImportBoundaries,
	type Violation,
} from "../../scripts/check_import_boundaries.js";
import { makeProject, removeProjects } from "../support/boundary_project.js";

afterEach(removeProjects);

const files = (f: Record<string, string>): Violation[] =>
	checkImportBoundaries(makeProject({ files: f }));
const pairs = (v: readonly Violation[], rule: string) =>
	v.filter((x) => x.rule === rule).map((x) => [x.file, x.imported]);

const PHONE = "src/owner/phone/app.ts";
const PHONE_SRC = `import Fastify from "fastify";\nimport { z } from "zod";\nexport const buildPhoneApp = () => [Fastify, z];\n`;

describe("src/owner/phone is owner world", () => {
	test("the phone server's folder may import fastify and zod, as src/owner/http does", () => {
		const v = files({ [PHONE]: PHONE_SRC });
		expect(pairs(v, "package-not-allowed")).toEqual([]);
		expect(v).toEqual([]);
	});

	test("the receptionist importing src/owner/phone is refused", () => {
		const v = files({
			[PHONE]: "export const buildPhoneApp = 1;\n",
			"src/receptionist/r.ts": `import { buildPhoneApp } from "../owner/phone/app.js";\nexport const r = buildPhoneApp;\n`,
		});
		expect(pairs(v, "no-owner-from-public")).toEqual([
			["src/receptionist/r.ts", PHONE],
		]);
	});

	test("a public tool importing src/owner/phone, directly or through a chain, is refused", () => {
		const v = files({
			[PHONE]: "export const buildPhoneApp = 1;\n",
			"src/domain/relay.ts": `export { buildPhoneApp } from "../owner/phone/app.js";\n`,
			"src/tools/public/t.ts": `import { buildPhoneApp } from "../../domain/relay.js";\nexport const t = buildPhoneApp;\n`,
			"src/tools/public/u.ts": `import { buildPhoneApp } from "../../owner/phone/app.js";\nexport const u = buildPhoneApp;\n`,
		});
		// The check names the edge where the chain enters owner code.
		const hit = pairs(v, "no-owner-from-public");
		expect(hit).toContainEqual(["src/tools/public/u.ts", PHONE]);
		expect(hit).toContainEqual(["src/domain/relay.ts", PHONE]);
	});

	test("the phone server command is an owner entrypoint: the brain's server may not import it", () => {
		const v = files({
			[PHONE]: "export const buildPhoneApp = 1;\n",
			"src/cli/owner_phone_server.ts": `import { buildPhoneApp } from "../owner/phone/app.js";\nexport const s = buildPhoneApp;\n`,
			"src/http/brain/b.ts": `import { s } from "../../cli/owner_phone_server.js";\nexport const b = s;\n`,
		});
		// The chain from the brain's file is refused where it enters owner code.
		expect(pairs(v, "no-owner-from-public")).toEqual([
			["src/cli/owner_phone_server.ts", PHONE],
		]);
		expect(v.map((x) => x.file)).toContain("src/http/brain/b.ts");
	});
});
