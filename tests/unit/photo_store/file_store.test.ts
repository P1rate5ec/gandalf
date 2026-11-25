import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { FilePhotoStore } from "../../../src/adapters/photo_store/file_store.js";

let root: string;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "photos-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("a photo is kept under a random name, private to this user, and read back", async () => {
	const store = new FilePhotoStore(join(root, "a", "b"));
	const name = await store.put(Buffer.from("picture"), "jpg");
	expect(name).toMatch(/^[a-f0-9]{48}\.jpg$/);
	expect((await store.get(name))?.toString()).toBe("picture");
	expect(statSync(join(root, "a", "b")).mode & 0o777).toBe(0o700);
	expect(statSync(join(root, "a", "b", name)).mode & 0o777).toBe(0o600);
	expect(await store.put(Buffer.from("picture"), "jpg")).not.toBe(name);
});
test("a name that is not one of ours reaches no file", async () => {
	writeFileSync(join(root, "secret"), "no");
	const store = new FilePhotoStore(join(root, "p"));
	for (const name of [
		"../secret",
		"secret",
		"",
		"/etc/passwd",
		`${"a".repeat(48)}.jpg/..`,
	])
		expect(await store.get(name)).toBeNull();
	await store.remove("../secret");
	expect(readdirSync(root)).toContain("secret");
});
test("a link in the folder is not followed", async () => {
	writeFileSync(join(root, "secret"), "no");
	mkdirSync(join(root, "p"));
	const name = `${"a".repeat(48)}.png`;
	symlinkSync(join(root, "secret"), join(root, "p", name));
	expect(await new FilePhotoStore(join(root, "p")).get(name)).toBeNull();
});
test("listed with their age, removed once, and an absent folder is empty", async () => {
	const store = new FilePhotoStore(join(root, "p"));
	expect(await store.list()).toEqual([]);
	const name = await store.put(Buffer.from("x"), "webp");
	writeFileSync(join(root, "p", "note.txt"), "not ours");
	const listed = await store.list();
	expect(listed.map((f) => f.name)).toEqual([name]);
	expect(Math.abs((listed[0]?.modified_ms ?? 0) - Date.now())).toBeLessThan(
		60_000,
	);
	await store.remove(name);
	await store.remove(name);
	expect(await store.get(name)).toBeNull();
});
