import {
	mkdtempSync,
	readdirSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FolderPhotoStore } from "../../../src/adapters/photos/folder.js";
import { runContactDelete } from "../../../src/cli/contact_delete.js";
import { jobPhotos } from "../../../src/db/schema.js";
import {
	MAX_PHOTO_BYTES,
	photoMediaType,
} from "../../../src/domain/office/photo_bytes.js";
import { createJob } from "../../../src/services/follow_ups/owner_jobs.js";
import {
	addPhoto,
	describePhoto,
	photosOfJob,
	readPhoto,
	removePhoto,
	sweepRemovedPhotos,
} from "../../../src/services/office/photos.js";
import { must } from "../follow_ups/support.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { CONFIG, callTool, customer, gateOf, taskSaying } from "./support.js";

const PNG = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44,
	0x52, 0, 0, 0, 1,
]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const text = (s: string) => new Uint8Array(Buffer.from(s, "latin1"));
const WEBP = text("RIFF\0\0\0\0WEBPVP8 rest");

let deps: TestDeps;
let dir: string;
let store: FolderPhotoStore;
let job_id: string;
let contact_id: string;
beforeEach(async () => {
	deps = await createTestDeps(CONFIG);
	dir = join(mkdtempSync(join(tmpdir(), "photos-")), "job_photos");
	store = new FolderPhotoStore(dir);
	contact_id = (await customer(deps)).contact_id;
	job_id = (await must(createJob(deps, { contact_id }))).job_id;
});
afterEach(async () => {
	await deps.close();
});
const add = (over: Record<string, unknown> = {}) =>
	addPhoto(deps, store, {
		job_id,
		stage: "before",
		caption: "The old deck",
		bytes: PNG,
		...over,
	});

describe("what a photo is", () => {
	test("its own first bytes, never a name", () => {
		expect(photoMediaType(PNG)).toBe("image/png");
		expect(photoMediaType(JPEG)).toBe("image/jpeg");
		expect(photoMediaType(WEBP)).toBe("image/webp");
		for (const bad of [
			"",
			"<svg xmlns='x'></svg>",
			"GIF89a",
			"%PDF-1.7",
			"RIFF....WAVEfmt ",
			"<!doctype html>",
			"\x89PNG\r\n\x1a\nxxxxIDAT",
		])
			expect(photoMediaType(text(bad)), bad).toBeUndefined();
	});
});

describe("the photo log", () => {
	test("kept under a random name in a private folder, read back as it was, listed newest first", async () => {
		const { photo_id } = await must(add());
		deps.clock.advance(1000);
		await must(add({ bytes: JPEG, stage: "after", caption: "" }));
		const files = readdirSync(dir);
		expect(files).toHaveLength(2);
		for (const name of files) {
			expect(name).toMatch(/^[0-9a-f]{32}\.(png|jpg)$/);
			expect(statSync(join(dir, name)).mode & 0o777).toBe(0o600);
		}
		expect(statSync(dir).mode & 0o777).toBe(0o700);
		expect((await photosOfJob(deps, job_id)).map((p) => p.stage)).toEqual([
			"after",
			"before",
		]);
		expect(await readPhoto(deps, store, photo_id)).toEqual({
			media_type: "image/png",
			bytes: PNG,
		});
		await must(
			describePhoto(deps, { photo_id, stage: "issue", caption: "Rot" }),
		);
		expect((await photosOfJob(deps, job_id))[1]).toMatchObject({
			stage: "issue",
			caption: "Rot",
		});
	});

	test("refused, and no file is left: not a photo, too large, a stage or a job that is not there", async () => {
		const large = new Uint8Array(MAX_PHOTO_BYTES + 1);
		large.set(JPEG);
		for (const bad of [
			{ bytes: text("<svg>") },
			{ bytes: new Uint8Array() },
			{ bytes: large },
			{ stage: "later" },
			{ job_id: contact_id },
			{ job_id: "x" },
			{ caption: "x".repeat(301) },
		])
			expect((await add(bad)).ok).toBe(false);
		expect(await deps.db.select().from(jobPhotos)).toEqual([]);
		expect(() => readdirSync(dir)).toThrow();
	});

	test("a file changed on disk is not served", async () => {
		const { photo_id } = await must(add());
		writeFileSync(join(dir, readdirSync(dir)[0] ?? ""), "<script>");
		expect(await readPhoto(deps, store, photo_id)).toBeUndefined();
	});

	test("removed: out of view at once, and the sweep deletes the file", async () => {
		const { photo_id } = await must(add());
		await must(removePhoto(deps, { photo_id }));
		expect(await photosOfJob(deps, job_id)).toEqual([]);
		expect(await readPhoto(deps, store, photo_id)).toBeUndefined();
		expect((await removePhoto(deps, { photo_id })).ok).toBe(false);
		expect(await sweepRemovedPhotos(deps, store)).toEqual({
			deleted: 1,
			failed: 0,
		});
		expect(readdirSync(dir)).toEqual([]);
		expect(await sweepRemovedPhotos(deps, store)).toEqual({
			deleted: 0,
			failed: 0,
		});
	});

	test("a file that cannot be deleted is counted and stays to be tried again", async () => {
		const { photo_id } = await must(add());
		await must(removePhoto(deps, { photo_id }));
		const broken = {
			...store,
			put: store.put,
			read: store.read,
			remove: async () => {
				throw new Error("busy");
			},
		};
		expect(await sweepRemovedPhotos(deps, broken)).toEqual({
			deleted: 0,
			failed: 1,
		});
		expect((await sweepRemovedPhotos(deps, store)).deleted).toBe(1);
	});

	test("erasing the customer removes their photos, files included", async () => {
		await must(add());
		const out: string[] = [];
		const code = await runContactDelete(
			["--contact-id", contact_id, "--confirm"],
			{
				deps,
				job_photos: store,
				spoolDir: join(dir, "none"),
				stdout: (t) => out.push(t),
				stderr: (t) => out.push(t),
			},
		);
		expect(code).toBe(0);
		expect(readdirSync(dir)).toEqual([]);
		expect(out.join("")).toContain("deleted 1 job photo file(s)");
		const [row] = await deps.db.select().from(jobPhotos);
		expect(row?.caption).toBeNull();
		expect(row?.fileDeletedAt).not.toBeNull();
	});
});

describe("the folder", () => {
	test("takes only its own names, follows no link, overwrites nothing", async () => {
		for (const name of [
			"../x.png",
			"a.png",
			"/etc/passwd",
			`${"a".repeat(32)}.svg`,
		])
			await expect(store.put(name, PNG)).rejects.toThrow();
		const name = `${"a".repeat(32)}.png`;
		await store.put(name, PNG);
		await expect(store.put(name, JPEG)).rejects.toThrow();
		const link = `${"b".repeat(32)}.png`;
		symlinkSync(join(dir, name), join(dir, link));
		await expect(store.read(link)).rejects.toThrow();
		expect(await store.read(`${"c".repeat(32)}.png`)).toBeUndefined();
		const linked = new FolderPhotoStore(`${dir}-link`);
		symlinkSync(dir, `${dir}-link`);
		await expect(linked.read(name)).rejects.toThrow();
		await expect(linked.put(`${"d".repeat(32)}.png`, PNG)).rejects.toThrow();
	});
});

describe("the owner's agent", () => {
	test("lists photos free; a caption and a removal wait for the owner's yes", async () => {
		const { photo_id } = await must(add());
		const task = await taskSaying(deps, "show me the photos");
		expect(gateOf("job_photos_list", { job_id })).toBe("run");
		expect(
			gateOf("job_photo_describe", { photo_id, stage: "after", caption: "" }),
		).toBe("approve");
		expect(gateOf("job_photo_remove", { photo_id })).toBe("approve");
		const listed = await callTool(deps, task, "job_photos_list", { job_id });
		expect(listed.data?.photos).toMatchObject([{ photo_id, stage: "before" }]);
		expect(JSON.stringify(listed.data)).not.toContain("old deck");
		await callTool(deps, task, "job_photo_remove", { photo_id });
		expect(await photosOfJob(deps, job_id)).toEqual([]);
	});
});
