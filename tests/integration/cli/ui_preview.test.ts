import { createHash } from "node:crypto";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import {
	MARKER_FILE,
	prepareOutDir,
	runUiPreview,
} from "../../../src/cli/ui_preview.js";
import { runUiPreviewData } from "../../../src/cli/ui_preview_data.js";
import { openSnapshotDatabase } from "../../../src/db/template.js";
import { OFFICE_LIST_PAGES } from "../../../src/http/admin/pages_office.js";
import {
	activeContentProblems,
	structureProblems,
} from "../http/page_checks.js";
import { definePreviewChecks } from "./preview_checks.js";
import { defineLayoutChecks } from "./preview_layout_checks.js";

/*
 * `pnpm ui:preview` (2026-11-17): two commands. The first builds a database from the demo
 * seed and real simulator runs and saves a snapshot; the second renders every inspection
 * page from that snapshot with the routes' own render functions and writes static files.
 * No server, no socket, no login anywhere.
 */

/*
 * Both steps read their "now" from `previewNow()`. It is pinned here to a fixed instant, noon
 * in the preview's zone (America/Toronto, EST), so the output does not depend on the real
 * hour: in the evening the UTC date is already tomorrow's. The evening and past-midnight
 * hours are pinned on their own in ui_preview_days.test.ts.
 */
vi.mock("../../../src/cli/ui_preview_settings.js", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("../../../src/cli/ui_preview_settings.js")
	>()),
	previewNow: () => new Date("2026-11-20T17:00:00.000Z"),
}));

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
let dir: string;
let out: string;
let snapshot: string;
let stdout = "";
let stderr = "";
let dataCode = -1;
let renderCode = -1;

beforeAll(async () => {
	dir = await mkdtemp(join(tmpdir(), "nick-ui-preview-"));
	out = join(dir, "pages");
	snapshot = join(dir, "work", "preview.tar");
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
const pages = () => readdirSync(out).filter((f) => f.endsWith(".html"));

/** The office's and the shop's records and forms, which hold plain forms as their lists do. */
const FORM_PAGE =
	/^(?:(?:functions|follow-ups)-(?:test-mode|sending-on|late)|(?:estimate|job|change-order|invoice|supplier|stock|inquiry)-\d+(?:-[a-z-]+)?|(?:estimates|invoices|suppliers)-new|price-book-import)\.html$/;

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
			"approvals.html",
			"calls.html",
			"contacts.html",
			"leads.html",
			"appointments.html",
			"tasks.html",
			// F-03a: the second page of an urgent item and the page of a held STOP.
			"urgent-1.html",
			"hold-1.html",
			"products.html",
			"offers.html",
			"more.html",
			"settings.html",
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
		expect(files.every((f) => f.endsWith(".html") || f === MARKER_FILE)).toBe(
			true,
		);
	});

	test("every internal link resolves to a written file; none is absolute", () => {
		for (const name of pages()) {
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
		for (const name of pages()) {
			const body = read(name);
			// The link check of the served pages expects "/"; here links are file names.
			const problems = activeContentProblems(body)
				.filter((p) => !p.startsWith("non-internal link"))
				.filter(
					(p) =>
						!(
							FORM_PAGE.test(name) ||
							[
								"approvals.html",
								// F-03a: tasks and leads are acted on from their pages.
								"tasks.html",
								"leads.html",
								"urgent-1.html",
								"hold-1.html",
								"desk.html",
								"functions.html",
								"follow-ups.html",
								"resale.html",
								"resale-stock.html",
								"resale-inquiries.html",
								"resale-buying.html",
								"resale-sales.html",
								"unanswered.html",
								...OFFICE_LIST_PAGES.map((page) => page.file),
							].includes(name)
						) ||
						(p !== "contains <input" &&
							p !== "unexpected element <input>" &&
							p !== "contains <form" &&
							p !== "contains <button" &&
							p !== "contains <textarea" &&
							p !== "unexpected element <textarea>" &&
							p !== "unexpected element <label>" &&
							p !== "unexpected element <select>" &&
							p !== "unexpected element <option>" &&
							p !== "unexpected element <form>" &&
							p !== "unexpected element <button>"),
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
		expect(read("contacts.html")).toContain("Deleted");
		expect(read("offers.html")).not.toContain("No product requests yet.");
		expect(read("index.html")).toContain("Simulated");
	});

	test("F-03a: an urgent row's Done opens its second page; a held STOP is settled on its own", () => {
		expect(read("tasks.html")).toContain('href="urgent-1.html"');
		expect(read("tasks.html")).toContain('href="hold-1.html"');
		expect(read("urgent-1.html")).toContain("Close this urgent item?");
		expect(read("urgent-1.html")).toContain("Yes, close it");
		expect(read("hold-1.html")).toContain("It was not a stop");
	});

	test("a usage error is exit 2 and writes nothing", async () => {
		let err = "";
		const ctx = { stdout: () => {}, stderr: (t: string) => (err += t) };
		expect(await runUiPreview(["--bogus"], ctx)).toBe(2);
		expect(await runUiPreviewData(["--bogus"], ctx)).toBe(2);
		expect(err).toMatch(/usage/);
	});
});

definePreviewChecks(read, pages);
defineLayoutChecks(() => out);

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

/*
 * Fix round 1 after the review of 7fac5b5 (2026-11-17): the preview refuses what it did
 * not make. UR-2: an output folder that exists, is not empty and holds no marker of an
 * earlier preview run, or any symbolic link. UR-3: a snapshot without the data step's
 * provenance marker. UR-7: a file that is not a snapshot (one line, no stack, no path).
 */
/** Every entry of a folder: name, kind and content hash, so "untouched" is byte-exact. */
function folderHash(folder: string): string {
	const hash = createHash("sha256");
	for (const name of readdirSync(folder).sort()) {
		const info = lstatSync(join(folder, name));
		hash.update(
			`${name}\0${info.isSymbolicLink() ? "link" : info.isFile() ? "file" : "other"}\0`,
		);
		if (info.isFile()) hash.update(readFileSync(join(folder, name)));
		hash.update("\0");
	}
	return hash.digest("hex");
}

function capture() {
	const io = { out: "", err: "" };
	return {
		io,
		ctx: {
			stdout: (t: string) => {
				io.out += t;
			},
			stderr: (t: string) => {
				io.err += t;
			},
		},
	};
}

function expectOneLineRefusal(io: { out: string; err: string }) {
	expect(io.err.trimEnd().split("\n")).toHaveLength(1);
	expect(io.err).toMatch(/^ui:preview: refused: /);
	expect(io.err).not.toMatch(/\n\s+at /);
	expect(io.err).not.toContain(dir);
	expect(io.err).not.toContain(tmpdir());
	expect(io.out).not.toMatch(/seeded|simulated/);
}

describe("ui:preview refuses what it did not make (fix round 1)", () => {
	test("UR-7: a file that is not a snapshot is one line and exit 1", async () => {
		const file = join(dir, "not-a-snapshot.tar");
		writeFileSync(file, "this is not a database snapshot\n");
		const target = join(dir, "ur7");
		const { io, ctx } = capture();
		expect(await runUiPreview(["--snapshot", file, "--out", target], ctx)).toBe(
			1,
		);
		expectOneLineRefusal(io);
		expect(existsSync(target)).toBe(false);
	});

	test("UR-3: a database snapshot without the data step's marker is refused", async () => {
		const plain = await openSnapshotDatabase();
		const bytes = await plain.snapshot();
		await plain.close();
		const file = join(dir, "unmarked.tar");
		writeFileSync(file, bytes);
		const target = join(dir, "ur3");
		const { io, ctx } = capture();
		expect(await runUiPreview(["--snapshot", file, "--out", target], ctx)).toBe(
			1,
		);
		expectOneLineRefusal(io);
		expect(io.err).toMatch(/marker/);
		expect(existsSync(target)).toBe(false);
	}, 60_000);

	test("UR-3: the snapshot and the pages are private (files 0600, folders 0700)", () => {
		expect(statSync(snapshot).mode & 0o777).toBe(0o600);
		expect(statSync(dirname(snapshot)).mode & 0o777).toBe(0o700);
		expect(statSync(out).mode & 0o777).toBe(0o700);
		for (const name of readdirSync(out))
			expect(statSync(join(out, name)).mode & 0o777, name).toBe(0o600);
	});

	test("UR-2: a folder it did not write is refused and left exactly as it was", async () => {
		const target = join(dir, "someone-elses");
		mkdirSync(target);
		writeFileSync(join(target, "index.html"), "my own page");
		const { io, ctx } = capture();
		expect(
			await runUiPreview(["--snapshot", snapshot, "--out", target], ctx),
		).toBe(1);
		expectOneLineRefusal(io);
		expect(readdirSync(target)).toEqual(["index.html"]);
		expect(readFileSync(join(target, "index.html"), "utf8")).toBe(
			"my own page",
		);
	}, 60_000);

	test("UR-2: its own folder (marker present) is refreshed; other files stay", async () => {
		writeFileSync(join(out, "notes.txt"), "keep me");
		const listed = readFileSync(join(out, MARKER_FILE), "utf8");
		expect(listed).toContain("index.html");
		const { io, ctx } = capture();
		expect(
			await runUiPreview(["--snapshot", snapshot, "--out", out], ctx),
		).toBe(0);
		expect(io.err).toBe("");
		expect(readFileSync(join(out, "notes.txt"), "utf8")).toBe("keep me");
		expect(existsSync(join(out, "index.html"))).toBe(true);
		rmSync(join(out, "notes.txt"));
	}, 60_000);

	test("UR-2: a symbolic link as the folder, or inside it, is refused", async () => {
		const real = join(dir, "real-target");
		mkdirSync(real);
		const link = join(dir, "linked-out");
		symlinkSync(real, link);
		const first = capture();
		expect(
			await runUiPreview(["--snapshot", snapshot, "--out", link], first.ctx),
		).toBe(1);
		expectOneLineRefusal(first.io);
		expect(readdirSync(real)).toEqual([]);

		const victim = join(dir, "victim.txt");
		writeFileSync(victim, "untouched");
		rmSync(join(out, "calls.html"));
		symlinkSync(victim, join(out, "calls.html"));
		const second = capture();
		expect(
			await runUiPreview(["--snapshot", snapshot, "--out", out], second.ctx),
		).toBe(1);
		expectOneLineRefusal(second.io);
		expect(readFileSync(victim, "utf8")).toBe("untouched");
		expect(lstatSync(join(out, "calls.html")).isSymbolicLink()).toBe(true);
		rmSync(join(out, "calls.html"));
	}, 60_000);

	test("UR2-3: a folder with files and no marker is refused everywhere, its own page names included", async () => {
		const legacy = join(dir, "legacy");
		mkdirSync(legacy);
		writeFileSync(join(legacy, "index.html"), "old preview page");
		writeFileSync(join(legacy, "call-3.html"), "old preview page");
		const before = folderHash(legacy);
		await expect(prepareOutDir(legacy, ["index.html"])).rejects.toThrow(
			/not written by ui:preview/,
		);
		expect(folderHash(legacy)).toBe(before);
		expect(
			readFileSync(resolve(ROOT, "src/cli/ui_preview.ts"), "utf8"),
		).not.toMatch(/legacy/i);
	});

	test("UR2-1: a page name the marker does not list is refused before anything is deleted or written", async () => {
		const target = join(dir, "ur2-1");
		const first = capture();
		expect(
			await runUiPreview(["--snapshot", snapshot, "--out", target], first.ctx),
		).toBe(0);
		const pagesWritten = readdirSync(target).filter((f) => f.endsWith(".html"));
		const victim =
			pagesWritten
				.filter((f) => f.startsWith("contact-"))
				.sort()
				.at(-1) ?? "";
		expect(victim).not.toBe("");
		// The person's own file under a name the next run writes, not in the marker.
		writeFileSync(join(target, victim), "a person's own page");
		const markerPath = join(target, MARKER_FILE);
		writeFileSync(
			markerPath,
			readFileSync(markerPath, "utf8")
				.split("\n")
				.filter((line) => line !== victim)
				.join("\n"),
		);
		const before = folderHash(target);
		const second = capture();
		expect(
			await runUiPreview(["--snapshot", snapshot, "--out", target], second.ctx),
		).toBe(1);
		expectOneLineRefusal(second.io);
		expect(folderHash(target)).toBe(before);
	}, 120_000);

	test("UR2-2: a marker naming a file the preview never writes is refused, the folder untouched", async () => {
		const target = join(dir, "ur2-2");
		mkdirSync(target);
		writeFileSync(join(target, "keep.txt"), "keep me");
		writeFileSync(join(target, "index.html"), "old");
		writeFileSync(
			join(target, MARKER_FILE),
			"# Written by pnpm ui:preview.\nindex.html\nkeep.txt\n../x\n",
		);
		writeFileSync(join(dir, "x"), "outside the folder");
		const before = folderHash(target);
		const outside = readFileSync(join(dir, "x"), "utf8");
		const { io, ctx } = capture();
		expect(
			await runUiPreview(["--snapshot", snapshot, "--out", target], ctx),
		).toBe(1);
		expectOneLineRefusal(io);
		expect(folderHash(target)).toBe(before);
		expect(readFileSync(join(dir, "x"), "utf8")).toBe(outside);
		for (const listed of [["keep.txt"], ["../x"]]) {
			writeFileSync(
				join(target, MARKER_FILE),
				`# Written by pnpm ui:preview.\nindex.html\n${listed[0]}\n`,
			);
			const again = folderHash(target);
			await expect(prepareOutDir(target, ["index.html"])).rejects.toThrow(
				/never writes/,
			);
			expect(folderHash(target)).toBe(again);
		}
	}, 120_000);
});
