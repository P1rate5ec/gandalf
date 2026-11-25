import {
	linkSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { FsPhotoStore } from "../../../src/adapters/photo_store/fs.js";
import { MAX_PHOTO_BYTES } from "../../../src/domain/resale/images.js";
import { JPEG, PNG } from "../../support/photos.js";

let dir: string;
let store: FsPhotoStore;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "resale-"));
	store = new FsPhotoStore(join(dir, "resale"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("a photo is kept under a random name with the mode of a private file", async () => {
	const name = await store.put(JPEG, "image/jpeg");
	expect(name).toMatch(/^[0-9a-f]{32}\.jpg$/);
	expect(await store.put(JPEG, "image/jpeg")).not.toBe(name);
	expect(Buffer.from((await store.read(name)) ?? [])).toEqual(JPEG);
	expect(statSync(join(dir, "resale/photos", name)).mode & 0o777).toBe(0o600);
	await store.remove(name);
	expect(await store.read(name)).toBeUndefined();
});

test("only a stored name is ever read or removed", async () => {
	writeFileSync(join(dir, "secret.jpg"), JPEG);
	for (const bad of [
		"../../secret.jpg",
		"x.jpg",
		"",
		"a".repeat(32),
		"/etc/passwd",
	]) {
		expect(await store.read(bad)).toBeUndefined();
		await store.remove(bad);
	}
	expect(readFileSync(join(dir, "secret.jpg"))).toEqual(JPEG);
});

test("the inbox gives plain files only: no folder, link, hidden or oversized file", async () => {
	const inbox = join(dir, "resale/inbox");
	mkdirSync(inbox, { recursive: true });
	writeFileSync(join(inbox, "IMG 1.JPG"), JPEG);
	writeFileSync(join(inbox, ".hidden.jpg"), JPEG);
	writeFileSync(
		join(inbox, "big.png"),
		Buffer.concat([PNG, Buffer.alloc(MAX_PHOTO_BYTES)]),
	);
	mkdirSync(join(inbox, "folder.jpg"));
	writeFileSync(join(dir, "outside.jpg"), JPEG);
	symlinkSync(join(dir, "outside.jpg"), join(inbox, "link.jpg"));
	linkSync(join(dir, "outside.jpg"), join(inbox, "hard.jpg"));
	expect(await store.listInbox()).toEqual(["IMG 1.JPG", "big.png"]);
	expect(Buffer.from((await store.readInbox("IMG 1.JPG")) ?? [])).toEqual(JPEG);
	for (const bad of [
		"big.png",
		"link.jpg",
		"hard.jpg",
		"folder.jpg",
		"../outside.jpg",
		".hidden.jpg",
		"none.jpg",
	])
		expect(await store.readInbox(bad)).toBeUndefined();
	await store.removeInbox("IMG 1.JPG");
	await store.removeInbox("../../outside.jpg");
	expect(readdirSync(inbox)).not.toContain("IMG 1.JPG");
	expect(readdirSync(dir)).toContain("outside.jpg");
});

test("an export is a new random folder: the text and the photos, nothing else", async () => {
	const name = await store.put(PNG, "image/png");
	const folder = await store.exportListing("Oak chair\n\nSeat", [name]);
	expect(folder).toMatch(/^[0-9a-f]{32}$/);
	const path = join(dir, "resale/exports", folder);
	expect(readdirSync(path).sort()).toEqual(["listing.txt", "photo-1.png"]);
	expect(readFileSync(join(path, "listing.txt"), "utf8")).toBe(
		"Oak chair\n\nSeat\n",
	);
	expect(readFileSync(join(path, "photo-1.png"))).toEqual(PNG);
});
