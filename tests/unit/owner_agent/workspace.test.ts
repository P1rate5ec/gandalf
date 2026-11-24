// The workspace: one folder, no way out of it, no secrets files.
import {
	linkSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FsWorkspace } from "../../../src/adapters/computer/workspace_fs.js";

let base: string;
let root: string;
let ws: FsWorkspace;
beforeEach(() => {
	base = realpathSync(mkdtempSync(join(tmpdir(), "owner-ws-")));
	root = join(base, "work");
	mkdirSync(root);
	writeFileSync(join(base, "outside.txt"), "DECOY");
	ws = new FsWorkspace(root);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));
const code = (p: Promise<unknown>) =>
	p.then(
		() => "ok",
		(e: { code?: string }) => e.code ?? "other",
	);

describe("the workspace", () => {
	test("writes, reads, edits once, lists and searches", async () => {
		await ws.write("a/b/note.txt", "one two\nthree\n");
		expect(await ws.read("a/b/note.txt")).toBe("one two\nthree\n");
		await ws.edit("a/b/note.txt", "three", "four");
		expect(await code(ws.edit("a/b/note.txt", "nope", "x"))).toBe("no_match");
		expect(await code(ws.edit("a/b/note.txt", "o", "x"))).toBe("not_unique");
		expect(await ws.list(".")).toEqual([{ path: "a", kind: "folder" }]);
		expect(await ws.search("FOUR", ".")).toEqual([
			{ path: "a/b/note.txt", line: 2, text: "four" },
		]);
	});

	test.each([
		["../outside.txt", "outside"],
		["/etc/hosts", "outside"],
		["a/../../outside.txt", "outside"],
		[".env", "secret_path"],
		["a/.ssh/config", "secret_path"],
		["server.pem", "secret_path"],
	])("refuses %s", async (path, expected) => {
		expect(await code(ws.read(path))).toBe(expected);
		expect(await code(ws.write(path, "x"))).toBe(expected);
	});

	test("refuses a symlink, a symlinked folder and a hard link to a file outside", async () => {
		symlinkSync(join(base, "outside.txt"), join(root, "link.txt"));
		symlinkSync(base, join(root, "dir"));
		linkSync(join(base, "outside.txt"), join(root, "hard.txt"));
		expect(await code(ws.read("link.txt"))).toBe("symlink");
		expect(await code(ws.write("link.txt", "x"))).toBe("symlink");
		expect(await code(ws.read("dir/outside.txt"))).toBe("symlink");
		expect(await code(ws.write("dir/new.txt", "x"))).toBe("symlink");
		expect(await code(ws.read("hard.txt"))).toBe("hard_link");
		expect(await code(ws.write("hard.txt", "x"))).toBe("hard_link");
		expect(readFileSync(join(base, "outside.txt"), "utf8")).toBe("DECOY");
		expect(await ws.search("DECOY", ".")).toEqual([]);
		expect((await ws.list(".")).map((e) => e.path)).toEqual(["hard.txt"]);
	});

	test("a root that is itself a symlink, or not a folder, is refused", () => {
		symlinkSync(root, join(base, "alias"));
		expect(() => new FsWorkspace(join(base, "alias"))).toThrow();
		expect(() => new FsWorkspace(join(base, "outside.txt"))).toThrow();
	});

	test("refuses large and binary files", async () => {
		writeFileSync(join(root, "big.txt"), "x".repeat(1_100_000));
		writeFileSync(join(root, "bin.dat"), Buffer.from([0, 1, 2]));
		expect(await code(ws.read("big.txt"))).toBe("too_large");
		expect(await code(ws.read("bin.dat"))).toBe("binary");
		expect(await code(ws.write("w.txt", "x".repeat(1_100_000)))).toBe(
			"too_large",
		);
	});
});
