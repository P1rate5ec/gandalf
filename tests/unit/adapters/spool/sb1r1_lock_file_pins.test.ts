// Sweep SB-1, fix round 1: pins for the reviewer's surviving mutation B3 (the staged file opened
// with `w` instead of `wx`). The staged file of a lock is created exclusively: a symbolic link or
// an existing file at the staged name is refused, never followed, written or removed, and no lock
// is made.
import {
	existsSync,
	lstatSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { tryCreate } from "../../../../src/adapters/spool/lock_file.js";

const TOKEN = "66666666-6666-4666-8666-666666666666";
const FACTS = { pid: process.pid, host: hostname(), token: TOKEN };

let dir: string | undefined;
afterEach(() => {
	if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
	dir = undefined;
});

function freshDir(): string {
	dir = mkdtempSync(join(tmpdir(), "sb1r1-pins-"));
	return dir;
}

describe("SB-1 r1 the staged file of a lock is created exclusively (wx)", () => {
	test("SB-1 r1 a symbolic link at the staged name: refused; the link and its target are unchanged; no lock is made", async () => {
		const d = freshDir();
		const path = join(d, "brain.lock");
		const staged = `${path}.${TOKEN}.new`;
		const target = join(d, "target.txt");
		writeFileSync(target, "untouched");
		symlinkSync(target, staged);
		await expect(tryCreate(path, FACTS)).rejects.toMatchObject({
			code: "EEXIST",
		});
		expect(readFileSync(target, "utf8")).toBe("untouched");
		expect(lstatSync(staged).isSymbolicLink()).toBe(true);
		expect(existsSync(path)).toBe(false);
	});

	test("SB-1 r1 an existing file at the staged name: refused; that file is neither written nor removed; no lock is made", async () => {
		const d = freshDir();
		const path = join(d, "brain.lock");
		const staged = `${path}.${TOKEN}.new`;
		writeFileSync(staged, "someone else's");
		await expect(tryCreate(path, FACTS)).rejects.toMatchObject({
			code: "EEXIST",
		});
		expect(readFileSync(staged, "utf8")).toBe("someone else's");
		expect(existsSync(path)).toBe(false);
	});
});
