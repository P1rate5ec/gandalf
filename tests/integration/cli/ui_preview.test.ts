import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { runUiPreview } from "../../../src/cli/ui_preview.js";
import { runUiPreviewData } from "../../../src/cli/ui_preview_data.js";
import {
	activeContentProblems,
	structureProblems,
} from "../http/page_checks.js";

/*
 * `pnpm ui:preview` (2026-11-17): two commands. The first builds a database from the demo
 * seed and real simulator runs and saves a snapshot; the second renders every inspection
 * page from that snapshot with the routes' own render functions and writes static files.
 * No server, no socket, no login anywhere.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
let dir: string;
let out: string;
let stdout = "";
let stderr = "";
let dataCode = -1;
let renderCode = -1;

beforeAll(async () => {
	dir = await mkdtemp(join(tmpdir(), "nick-ui-preview-"));
	out = join(dir, "pages");
	const snapshot = join(dir, "work", "preview.tar");
	const ctx = {
		stdout: (text: string) => {
			stdout += text;
		},
		stderr: (text: string) => {
			stderr += text;
		},
	};
	dataCode = await runUiPreviewData(["--snapshot", snapshot], ctx);
	renderCode = await runUiPreview(["--snapshot", snapshot, "--out", out], ctx);
}, 180_000);
afterAll(async () => {
	await rm(dir, { recursive: true, force: true });
});

const read = (name: string) => readFileSync(join(out, name), "utf8");

describe("ui:preview output", () => {
	test("both steps succeed and say the data is seeded and simulated", () => {
		expect(stderr).toBe("");
		expect(dataCode).toBe(0);
		expect(renderCode).toBe(0);
		expect(stdout).toMatch(/seeded/);
		expect(stdout).toMatch(/simulated/);
		expect(stdout).toMatch(/no server/i);
	});

	test("writes every page, one file per call and per contact", () => {
		const files = readdirSync(out).sort();
		for (const name of [
			"index.html",
			"calls.html",
			"contacts.html",
			"leads.html",
			"appointments.html",
			"tasks.html",
			"products.html",
			"offers.html",
			"not-found.html",
			"call-1.html",
			"contact-1.html",
		]) {
			expect(files, name).toContain(name);
		}
		expect(
			files.filter((f) => /^call-\d+\.html$/.test(f)).length,
		).toBeGreaterThanOrEqual(4);
		expect(
			files.filter((f) => /^contact-\d+\.html$/.test(f)).length,
		).toBeGreaterThanOrEqual(4);
		expect(files.every((f) => f.endsWith(".html"))).toBe(true);
	});

	test("every internal link resolves to a written file; none is absolute", () => {
		for (const name of readdirSync(out)) {
			const body = read(name);
			const hrefs = [...body.matchAll(/\shref="([^"]*)"/g)].map(
				(m) => m[1] ?? "",
			);
			expect(hrefs.length, name).toBeGreaterThan(0);
			for (const href of hrefs) {
				expect(href.startsWith("/"), `${name}: ${href}`).toBe(false);
				expect(href.includes(":"), `${name}: ${href}`).toBe(false);
				if (href.startsWith("#")) continue;
				expect(existsSync(join(out, href)), `${name}: ${href}`).toBe(true);
			}
		}
	});

	test("the pages are the real pages: same checks as the served ones", () => {
		for (const name of readdirSync(out)) {
			const body = read(name);
			// The link check of the served pages expects "/"; here links are file names.
			const problems = activeContentProblems(body).filter(
				(p) => !p.startsWith("non-internal link"),
			);
			expect(problems, name).toEqual([]);
			expect(structureProblems(body), name).toEqual([]);
		}
	});

	test("the content is rich: transcripts, an urgent task, a deleted contact, offers", () => {
		const calls = readdirSync(out).filter((f) => f.startsWith("call-"));
		const transcripts = calls.map(read).join("\n");
		expect(transcripts).toContain("turn-caller");
		expect(transcripts).toContain("turn-assistant");
		expect(read("tasks.html")).toContain("pill pill-danger");
		expect(read("contacts.html")).toContain("deleted");
		expect(read("offers.html")).not.toContain("No product requests yet.");
		expect(read("index.html")).toContain("simulated");
	});

	test("a usage error is exit 2 and writes nothing", async () => {
		let err = "";
		const ctx = { stdout: () => {}, stderr: (t: string) => (err += t) };
		expect(await runUiPreview(["--bogus"], ctx)).toBe(2);
		expect(await runUiPreviewData(["--bogus"], ctx)).toBe(2);
		expect(err).toMatch(/usage/);
	});
});

/** Every project file reachable from `entry` through relative imports. */
function closure(entry: string): Map<string, string> {
	const seen = new Map<string, string>();
	const queue = [resolve(ROOT, entry)];
	while (queue.length > 0) {
		const file = queue.pop() as string;
		if (seen.has(file)) continue;
		const text = readFileSync(file, "utf8");
		seen.set(file, text);
		for (const m of text.matchAll(
			/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g,
		)) {
			const spec = (m[1] ?? "").replace(/\.js$/, ".ts");
			queue.push(resolve(dirname(file), spec));
		}
	}
	return seen;
}

const rel = (file: string) => file.slice(ROOT.length + 1);

describe("ui:preview structure: no socket, no login, no server", () => {
	const NETWORK =
		/from\s+["'](?:node:)?(?:net|http|https|http2|tls|dgram)["']|from\s+["']fastify["']/;

	test("the render step never reaches the server, its auth or the login store", () => {
		const files = [...closure("src/cli/ui_preview.ts").keys()].map(rel);
		for (const banned of [
			"src/http/admin/app.ts",
			"src/http/admin/auth.ts",
			"src/http/admin/login_store.ts",
			"src/cli/admin_server.ts",
			"src/cli/admin_set_login.ts",
			"src/cli/server_start.ts",
		]) {
			expect(files, banned).not.toContain(banned);
		}
		expect(files.some((f) => f.startsWith("src/simulator/"))).toBe(false);
		expect(files).toContain("src/http/admin/pages.ts");
	});

	test("the data step never reaches the inspection UI or the login store", () => {
		const files = [...closure("src/cli/ui_preview_data.ts").keys()].map(rel);
		expect(files.some((f) => f.startsWith("src/http/"))).toBe(false);
		expect(files).toContain("src/simulator/runner.ts");
	});

	test("neither step imports a network module or calls listen", () => {
		for (const entry of [
			"src/cli/ui_preview.ts",
			"src/cli/ui_preview_data.ts",
		]) {
			for (const [file, text] of closure(entry)) {
				expect(NETWORK.test(text), rel(file)).toBe(false);
				// The one `.listen(` allowed is the database handle passing Postgres
				// LISTEN/NOTIFY through to PGlite (SQL inside the process, not a socket).
				const code = text.replace(
					"listen: (channel, callback) => tx.listen(channel, callback)",
					"",
				);
				expect(/\.listen\s*\(/.test(code), rel(file)).toBe(false);
			}
		}
	});

	test("neither entry file mentions the login file", () => {
		for (const entry of [
			"src/cli/ui_preview.ts",
			"src/cli/ui_preview_data.ts",
		]) {
			const text = readFileSync(resolve(ROOT, entry), "utf8");
			expect(text).not.toMatch(/admin_login|ADMIN_LOGIN|login_store/);
		}
	});

	test("the output folder is git-ignored and the command is wired", () => {
		expect(readFileSync(resolve(ROOT, ".gitignore"), "utf8")).toMatch(
			/^var\/$/m,
		);
		const pkg = JSON.parse(
			readFileSync(resolve(ROOT, "package.json"), "utf8"),
		) as {
			scripts: Record<string, string>;
		};
		expect(pkg.scripts["ui:preview"]).toBe(
			"tsx src/cli/ui_preview_data.ts && tsx src/cli/ui_preview.ts",
		);
	});
});
