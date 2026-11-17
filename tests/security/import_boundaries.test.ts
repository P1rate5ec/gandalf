import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
	checkImportBoundaries,
	extractModuleSpecifiers,
	formatViolation,
	type Violation,
} from "../../scripts/check_import_boundaries.js";
import { makeProject, removeProjects } from "../support/boundary_project.js";

afterEach(removeProjects);

/**
 * Build a tiny project: { "src/a/b.ts": "import ..." } and check it. Since D-030 a bare
 * specifier must resolve to a declared, locked, installed package, so every package a
 * fixture names is installed as a stub, as `pnpm install` would.
 */
function check(files: Record<string, string>): Violation[] {
	return checkImportBoundaries(makeProject({ files }));
}

const rulesOf = (violations: Violation[]) => violations.map((v) => v.rule);

describe("extractModuleSpecifiers", () => {
	test("finds static, type, side-effect, re-export, dynamic and multi-line imports", () => {
		const source = `
import a from "pkg-a";
import type { B } from 'pkg-b';
import "side-effect";
import {
	c,
	d,
} from "./multi.js";
export * from "./star.js";
export { e } from "./named.js";
export type { F } from "./type.js";
const lazy = await import("dyn-pkg");
const old = require("cjs-pkg");
`;
		expect(extractModuleSpecifiers(source)).toEqual([
			"pkg-a",
			"pkg-b",
			"side-effect",
			"./multi.js",
			"./star.js",
			"./named.js",
			"./type.js",
			"dyn-pkg",
			"cjs-pkg",
		]);
	});

	test("ignores comments, strings, template text and local exports", () => {
		const source = `
// import x from "commented-line";
/* import y from "commented-block"; */
const s = 'import z from "in-string"';
const t = \`import w from "in-template \${1 + 1}"\`;
export const local = 1;
export function f() {}
const re = /import q from "x"/;
import real from "real-pkg";
`;
		expect(extractModuleSpecifiers(source)).toEqual(["real-pkg"]);
	});
});

describe("rule 1: domain is pure", () => {
	test("clean: domain imports domain and allowed packages", () => {
		const v = check({
			"src/domain/shared/a.ts": "export const a = 1;",
			"src/domain/lead/b.ts": `import { a } from "../shared/a.js";
import { z } from "zod";
import yaml from "yaml";
import { parsePhoneNumber } from "libphonenumber-js";
export const b = [a, z, yaml, parsePhoneNumber];`,
		});
		expect(v).toEqual([]);
	});
	test("violation: domain imports db, node built-ins and other packages", () => {
		const v = check({
			"src/db/schema.ts": "export const s = 1;",
			"src/domain/x.ts": `import { s } from "../db/schema.js";
import { readFileSync } from "node:fs";
import path from "path";
import lodash from "lodash";
export const x = [s, readFileSync, path, lodash];`,
		});
		expect(rulesOf(v)).toEqual([
			"domain-pure",
			"domain-pure",
			"domain-pure",
			"domain-pure",
		]);
		// D-030 (BC-10): the line names the rule, the file and line, the specifier and the target.
		expect(formatViolation(v[0] as Violation)).toMatch(
			/^domain-pure src\/domain\/x\.ts:1 "\.\.\/db\/schema\.js" -> src\/db\/schema\.ts: /,
		);
	});
});

describe("rule 2: services layering", () => {
	test("clean", () => {
		const v = check({
			"src/domain/a.ts": "export const a = 1;",
			"src/db/client.ts": "export const c = 1;",
			"src/config/business.ts": "export const b = 1;",
			"src/adapters/llm/port.ts": "export interface P {}",
			"src/services/other.ts": "export const o = 1;",
			"src/services/s.ts": `import { a } from "../domain/a.js";
import { c } from "../db/client.js";
import { b } from "../config/business.js";
import type { P } from "../adapters/llm/port.js";
import { o } from "./other.js";
import { sql } from "drizzle-orm";
export const s = [a, c, b, o, sql];`,
		});
		expect(v).toEqual([]);
	});
	test("violation: services import adapter implementations, tools, receptionist", () => {
		const v = check({
			"src/adapters/llm/scripted.ts": "export const x = 1;",
			"src/tools/t.ts": "export const t = 1;",
			"src/receptionist/r.ts": "export const r = 1;",
			"src/services/s.ts": `import { x } from "../adapters/llm/scripted.js";
import { t } from "../tools/t.js";
import { r } from "../receptionist/r.js";
export const s = [x, t, r];`,
		});
		expect(rulesOf(v)).toEqual([
			"services-layer",
			"services-layer",
			"services-layer",
		]);
	});
});

describe("rule 3: public code never reaches owner code", () => {
	const owner = {
		"src/tools/owner/secret.ts": "export const secret = 1;",
		"src/owner/endpoint.ts": "export const endpoint = 1;",
	};
	for (const importer of [
		"src/tools/public/p.ts",
		"src/receptionist/r.ts",
		"src/http/brain/b.ts",
		"src/simulator/sim.ts",
	]) {
		const depth = importer.split("/").length - 1;
		const up = "../".repeat(depth - 1);
		test(`violation from ${importer}`, () => {
			const v = check({
				...owner,
				[importer]: `import { secret } from "${up}tools/owner/secret.js";
import { endpoint } from "${up}owner/endpoint.js";
export const p = [secret, endpoint];`,
			});
			// src/owner/** is additionally outside what tools may import (rule 4).
			expect(
				rulesOf(v).filter((r) => r === "no-owner-from-public"),
			).toHaveLength(2);
		});
	}
	test("clean: owner code may import owner code and services", () => {
		const v = check({
			"src/services/s.ts": "export const s = 1;",
			"src/tools/owner/a.ts": `import { s } from "../../services/s.js";
import { secret } from "./b.js";
export const a = [s, secret];`,
			"src/tools/owner/b.ts": "export const secret = 1;",
			"src/tools/public/p.ts": `import { s } from "../../services/s.js";
export const p = s;`,
		});
		expect(v).toEqual([]);
	});
});

describe("rule 4: tools layering", () => {
	test("clean", () => {
		const v = check({
			"src/services/s.ts": "export const s = 1;",
			"src/domain/d.ts": "export const d = 1;",
			"src/config/c.ts": "export const c = 1;",
			"src/adapters/clock/port.ts": "export interface Clock {}",
			"src/tools/registry.ts": "export const r = 1;",
			"src/tools/public/p.ts": `import { s } from "../../services/s.js";
import { d } from "../../domain/d.js";
import { c } from "../../config/c.js";
import type { Clock } from "../../adapters/clock/port.js";
import { r } from "../registry.js";
export const p = [s, d, c, r];`,
		});
		expect(v).toEqual([]);
	});
	test("violation: tools import db, adapter implementations, receptionist, http", () => {
		const v = check({
			"src/db/client.ts": "export const c = 1;",
			"src/adapters/clock/system.ts": "export const s = 1;",
			"src/receptionist/r.ts": "export const r = 1;",
			"src/http/h.ts": "export const h = 1;",
			"src/tools/public/p.ts": `import { c } from "../../db/client.js";
import { s } from "../../adapters/clock/system.js";
import { r } from "../../receptionist/r.js";
import { h } from "../../http/h.js";
export const p = [c, s, r, h];`,
		});
		expect(rulesOf(v)).toEqual([
			"tools-layer",
			"tools-layer",
			"tools-layer",
			"tools-layer",
		]);
	});
});

describe("rule 7: the admin UI reads through services only", () => {
	test("clean: services, config, domain, adapter ports and itself", () => {
		const v = check({
			"src/services/s.ts": "export const s = 1;",
			"src/config/c.ts": "export const c = 1;",
			"src/domain/d.ts": "export const d = 1;",
			"src/adapters/clock/port.ts": "export const p = 1;",
			"src/http/admin/other.ts": "export const o = 1;",
			"src/http/admin/a.ts": `import { s } from "../../services/s.js";
import { c } from "../../config/c.js";
import { d } from "../../domain/d.js";
import { p } from "../../adapters/clock/port.js";
import { o } from "./other.js";
import Fastify from "fastify";
import { createHash } from "node:crypto";
export const a = [s, c, d, p, o, Fastify, createHash];`,
		});
		expect(v).toEqual([]);
	});
	test("violation: db, receptionist, owner code and tools", () => {
		const v = check({
			"src/db/schema.ts": "export const s = 1;",
			"src/receptionist/r.ts": "export const r = 1;",
			"src/tools/owner/o.ts": "export const o = 1;",
			"src/tools/public/p.ts": "export const p = 1;",
			"src/http/admin/a.ts": `import { s } from "../../db/schema.js";
import { r } from "../../receptionist/r.js";
import { o } from "../../tools/owner/o.js";
import { p } from "../../tools/public/p.js";
export const a = [s, r, o, p];`,
		});
		// It also holds public and owner code in one closure (BR-5).
		expect(rulesOf(v)).toEqual([
			"one-world-per-closure",
			"http-admin-layer",
			"http-admin-layer",
			"http-admin-layer",
			"http-admin-layer",
		]);
	});
});

describe("rule 4b: the brain API and its shared helpers stay narrow", () => {
	test("http/brain may use services, domain, receptionist, tools, shared helpers and adapter ports", () => {
		const v = check({
			"src/services/s.ts": "export const s = 1;",
			"src/domain/d.ts": "export const d = 1;",
			"src/receptionist/r.ts": "export const r = 1;",
			"src/tools/registry.ts": "export const t = 1;",
			"src/http/shared/h.ts": "export const h = 1;",
			"src/adapters/llm/port.ts": "export type L = 1;",
			"src/http/brain/a.ts": `import { s } from "../../services/s.js";
import { d } from "../../domain/d.js";
import { r } from "../../receptionist/r.js";
import { t } from "../../tools/registry.js";
import { h } from "../shared/h.js";
import type { L } from "../../adapters/llm/port.js";
import Fastify from "fastify";
export const a = [s, d, r, t, h, Fastify];
export type X = L;`,
		});
		expect(v).toEqual([]);
	});

	test("http/brain may not import the database, adapter implementations, the simulator or the admin UI", () => {
		const v = check({
			"src/db/schema.ts": "export const s = 1;",
			"src/adapters/llm/scripted.ts": "export const x = 1;",
			"src/simulator/runner.ts": "export const y = 1;",
			"src/http/admin/app.ts": "export const z = 1;",
			"src/http/brain/a.ts": `import { s } from "../../db/schema.js";
import { x } from "../../adapters/llm/scripted.js";
import { y } from "../../simulator/runner.js";
import { z } from "../admin/app.js";
export const a = [s, x, y, z];`,
		});
		// Public code reaching the admin UI is also a closure finding (BR-12).
		expect(rulesOf(v)).toEqual([
			"http-brain-layer",
			"http-brain-layer",
			"http-brain-layer",
			"http-brain-layer",
			"public-no-admin",
		]);
	});

	test("http/brain may not import owner code (public side)", () => {
		const v = check({
			"src/tools/owner/o.ts": "export const o = 1;",
			"src/http/brain/a.ts": `import { o } from "../../tools/owner/o.js";
export const a = o;`,
		});
		expect(rulesOf(v)).toContain("no-owner-from-public");
	});

	test("http/shared imports only itself and adapter ports", () => {
		const v = check({
			"src/services/s.ts": "export const s = 1;",
			"src/adapters/clock/port.ts": "export type C = 1;",
			"src/http/brain/b.ts": "export const b = 1;",
			"src/http/shared/h.ts": `import { s } from "../../services/s.js";
import { b } from "../brain/b.js";
import type { C } from "../../adapters/clock/port.js";
import { createHash } from "node:crypto";
export const h = [s, b, createHash];
export type X = C;`,
		});
		expect(rulesOf(v)).toEqual(["http-shared-layer", "http-shared-layer"]);
	});
});

describe("rule 5: vendor SDKs only in adapters", () => {
	const vendors = [
		"@anthropic-ai/sdk",
		"openai",
		"twilio",
		"telnyx",
		"livekit-client",
		"@livekit/agents",
		"@deepgram/sdk",
		"elevenlabs",
		"@elevenlabs/client",
		"@cartesia/cartesia-js",
		"stripe",
		"@google/genai",
		"googleapis",
	];
	test("adapters may import vendors: never vendor-sdk-only-in-adapters there, and only the SDKs their allow-list row names (BR-3)", () => {
		const lines = vendors.map((v, i) => `import v${i} from "${v}";`).join("\n");
		const v = check({ "src/adapters/llm/anthropic.ts": lines });
		expect(
			rulesOf(v).filter((r) => r === "vendor-sdk-only-in-adapters"),
		).toEqual([]);
		expect(new Set(rulesOf(v))).toEqual(new Set(["package-not-allowed"]));
		expect(v.map((x) => x.imported)).not.toContain("@anthropic-ai/sdk");
		expect(v).toHaveLength(
			vendors.filter((x) => x !== "@anthropic-ai/sdk").length,
		);
	});
	for (const vendor of vendors) {
		test(`violation: ${vendor} outside adapters`, () => {
			const v = check({
				"src/services/s.ts": `import x from "${vendor}";\nexport const s = x;`,
			});
			expect(rulesOf(v)).toEqual(["vendor-sdk-only-in-adapters"]);
		});
	}
	test("a package that merely starts with a vendor-like word is not a vendor (the allow-list still refuses it, BR-3)", () => {
		expect(
			rulesOf(
				check({
					"src/services/s.ts": `import x from "openai-compatible-thing";\nexport const s = x;`,
				}),
			),
		).toEqual(["package-not-allowed"]);
	});
});

describe("rule 6: database packages only in db and services", () => {
	test("clean in src/db and src/services", () => {
		const v = check({
			"src/db/c.ts": `import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { drizzle } from "drizzle-orm/pglite";
export const c = [pg, PGlite, btree_gist, drizzle];`,
			"src/services/s.ts": `import { eq } from "drizzle-orm";
export const s = eq;`,
		});
		expect(v).toEqual([]);
	});
	for (const pkg of [
		"pg",
		"@electric-sql/pglite",
		"drizzle-orm",
		"drizzle-orm/pg-core",
	]) {
		test(`violation: ${pkg} in src/http`, () => {
			const v = check({
				"src/http/h.ts": `import x from "${pkg}";\nexport const h = x;`,
			});
			expect(rulesOf(v)).toEqual(["db-packages-only-in-db-and-services"]);
		});
	}
});

describe("real source tree", () => {
	test("has no violations", () => {
		const root = join(import.meta.dirname, "..", "..");
		expect(checkImportBoundaries(root).map(formatViolation)).toEqual([]);
	});
});
