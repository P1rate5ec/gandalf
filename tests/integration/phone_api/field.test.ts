// The "field" section of the phone API (lane field, D-168): the owner's job notes, and
// Idempotency-Key on the safe actions the phone may queue offline and send again. A retry with
// the same key and the same words is answered from the first answer and never done twice.
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { count, eq } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FsPhotoStore } from "../../../src/adapters/photo_store/fs.js";
import { FolderPhotoStore } from "../../../src/adapters/photos/folder.js";
import {
	jobPhotos,
	outboundMessages,
	ownerAgentPhoneIdempotency,
	ownerAlerts,
	ownerJobNotes,
	stockItems,
	tasks,
} from "../../../src/db/schema.js";
import {
	claimKey,
	finishKey,
	KEEP_MS,
	RUNNING_MS,
} from "../../../src/services/owner/phone_idempotency.js";
import { deleteContactData } from "../../../src/services/retention.js";
import { jpegWithMetadata, pngWithMetadata } from "../../support/photos.js";

const JPEG = jpegWithMetadata("GPS-1");
const PNG = pngWithMetadata("GPS-2");

import { TEST_CARD } from "../services/support.js";
import {
	CALL,
	CONTACT,
	type Harness,
	harness,
	INVOICE,
	JOB,
	type Json,
	seed,
} from "./support.js";

let h: Harness;
let folder = "";
let jobFolder = "";
beforeEach(async () => {
	folder = mkdtempSync(join(tmpdir(), "phone-field-"));
	jobFolder = mkdtempSync(join(tmpdir(), "phone-field-jobs-"));
	h = await harness({
		photos: new FsPhotoStore(folder),
		job_photos: new FolderPhotoStore(jobFolder),
	});
	await seed(h.deps);
});
afterEach(async () => {
	await h.close();
	rmSync(folder, { recursive: true, force: true });
	rmSync(jobFolder, { recursive: true, force: true });
});

const KEY_A = "field-key-aaaaaaaaaaaa-0001";
const KEY_B = "field-key-bbbbbbbbbbbb-0002";

/** A JSON POST with an Idempotency-Key, as the phone's queue sends it. */
async function keyed(
	path: string,
	key: string,
	body?: unknown,
	on: Harness = h,
): Promise<{ status: number; body: Json; replay: boolean }> {
	const res = await on.app.inject({
		method: "POST",
		url: `/m/v1${path}`,
		headers: {
			authorization: `Bearer ${on.token}`,
			"idempotency-key": key,
			...(body === undefined ? {} : { "content-type": "application/json" }),
		},
		...(body === undefined ? {} : { payload: JSON.stringify(body) }),
	});
	return {
		status: res.statusCode,
		body: res.body === "" ? null : res.json(),
		replay: res.headers["idempotent-replay"] === "true",
	};
}

/** A multipart POST; each call makes a new FormData, so a new random boundary, as a real retry. */
async function keyedForm(
	path: string,
	key: string,
	photo: Uint8Array,
	fields: Record<string, string> = {},
	on: Harness = h,
) {
	const form = new FormData();
	for (const [name, value] of Object.entries(fields)) form.append(name, value);
	form.append("photo", new Blob([new Uint8Array(photo)]), "photo");
	const req = new Request("http://x/", { method: "POST", body: form });
	const res = await on.app.inject({
		method: "POST",
		url: `/m/v1${path}`,
		headers: {
			authorization: `Bearer ${on.token}`,
			"idempotency-key": key,
			"content-type": req.headers.get("content-type") ?? "",
		},
		payload: Buffer.from(await req.arrayBuffer()),
	});
	return {
		status: res.statusCode,
		body: res.json(),
		replay: res.headers["idempotent-replay"] === "true",
		boundary: req.headers.get("content-type"),
	};
}

const rows = async (table: PgTable) =>
	(await h.deps.db.select({ n: count() }).from(table))[0]?.n ?? 0;

describe("job notes", () => {
	test("added typed or from voice, listed newest first; the answer holds no words", async () => {
		const first = await h.post(`/jobs/${JOB}/notes`, {
			text: "  Railing posts need longer screws.  ",
		});
		expect(first.status).toBe(201);
		expect(first.body).toEqual({
			note_id: expect.any(String),
			job_id: JOB,
			at: expect.stringMatching(/Z$/),
		});
		h.deps.clock.set(new Date(h.deps.clock.now().getTime() + 60_000));
		await h.post(`/jobs/${JOB}/notes`, {
			text: "Customer wants the stain darker.",
			source: "voice",
		});
		const listed = await h.get(`/jobs/${JOB}/notes`);
		expect(listed.body.notes.map((n: Json) => [n.text, n.source])).toEqual([
			["Customer wants the stain darker.", "voice"],
			["Railing posts need longer screws.", "typed"],
		]);
		expect(listed.body.notes[0]).toMatchObject({
			job_id: JOB,
			at: expect.any(String),
		});
	});

	test("refused: empty, too long, a card number, a control character, an unknown job, other fields", async () => {
		expect((await h.post(`/jobs/${JOB}/notes`, { text: "" })).status).toBe(400);
		expect(
			(await h.post(`/jobs/${JOB}/notes`, { text: "   " })).body.error,
		).toBe("bad_words");
		expect(
			(await h.post(`/jobs/${JOB}/notes`, { text: "x".repeat(2001) })).status,
		).toBe(422);
		expect(
			(await h.post(`/jobs/${JOB}/notes`, { text: `card ${TEST_CARD}` })).body
				.error,
		).toBe("bad_words");
		expect(
			(await h.post(`/jobs/${JOB}/notes`, { text: "bell\u0007" })).body.error,
		).toBe("bad_words");
		expect(
			(
				await h.post("/jobs/00000000-0000-4000-8000-0000000000b9/notes", {
					text: "hi",
				})
			).status,
		).toBe(404);
		expect(
			(await h.post("/jobs/not-a-uuid/notes", { text: "hi" })).status,
		).toBe(404);
		expect(
			(await h.post(`/jobs/${JOB}/notes`, { text: "hi", extra: 1 })).status,
		).toBe(400);
		expect(await rows(ownerJobNotes)).toBe(0);
		expect((await h.get("/jobs/not-a-uuid/notes")).body).toEqual({ notes: [] });
	});

	test("erased with the job's contact", async () => {
		await h.post(`/jobs/${JOB}/notes`, { text: "Pat's gate code is 4412." });
		expect((await deleteContactData(h.deps, CONTACT, "owner")).ok).toBe(true);
		const [note] = await h.deps.db.select().from(ownerJobNotes);
		expect(note?.body).toBe("[deleted]");
	});
});

describe("Idempotency-Key", () => {
	test("a job note sent twice with one key is kept once; the second answer is the first, marked as a replay", async () => {
		const one = await keyed(`/jobs/${JOB}/notes`, KEY_A, {
			text: "Check the footing.",
		});
		const two = await keyed(`/jobs/${JOB}/notes`, KEY_A, {
			text: "Check the footing.",
		});
		expect(one.status).toBe(201);
		expect(one.replay).toBe(false);
		expect(two).toEqual({ ...one, replay: true });
		expect(await rows(ownerJobNotes)).toBe(1);
		// A new key is a new note.
		await keyed(`/jobs/${JOB}/notes`, KEY_B, { text: "Check the footing." });
		expect(await rows(ownerJobNotes)).toBe(2);
		// The kept answer holds ids and the time, never the words.
		const kept = await h.deps.db.select().from(ownerAgentPhoneIdempotency);
		for (const k of kept) expect(k.response).not.toContain("footing");
	});

	test("the same key with other words is refused and nothing is done", async () => {
		await keyed(`/jobs/${JOB}/notes`, KEY_A, { text: "One thing." });
		const other = await keyed(`/jobs/${JOB}/notes`, KEY_A, {
			text: "Another thing.",
		});
		expect(other.status).toBe(422);
		expect(other.body.error).toBe("key_reused");
		const elsewhere = await keyed(
			`/alerts/00000000-0000-4000-8000-000000000999/ack`,
			KEY_A,
		);
		expect(elsewhere.body.error).toBe("key_reused");
		expect(await rows(ownerJobNotes)).toBe(1);
	});

	test("a malformed key, and a key on a route that is never queued, are refused before anything is done", async () => {
		expect(
			(await keyed(`/jobs/${JOB}/notes`, "short", { text: "x" })).status,
		).toBe(400);
		expect(
			(
				await keyed(`/jobs/${JOB}/notes`, "has spaces in it, sixteen+", {
					text: "x",
				})
			).status,
		).toBe(400);
		// Money and approvals: never replayed from a queue.
		const money = await keyed(`/invoices/${INVOICE}/void`, KEY_A, {
			total_minor: 1,
			number: 1,
		});
		expect(money).toMatchObject({
			status: 400,
			body: { error: "not_replayable" },
		});
		const approval = await keyed("/approvals/message:x", KEY_A, {
			answer: "approve",
			shown_sha256: "0".repeat(64),
		});
		expect(approval.body.error).toBe("not_replayable");
		expect(await rows(ownerJobNotes)).toBe(0);
		expect(await rows(ownerAgentPhoneIdempotency)).toBe(0);
	});

	test("a refusal is not kept: the same key, sent again once the problem is gone, is done", async () => {
		const bad = await keyed(
			`/jobs/00000000-0000-4000-8000-0000000000b9/notes`,
			KEY_A,
			{
				text: "x",
			},
		);
		expect(bad.status).toBe(404);
		expect(await rows(ownerAgentPhoneIdempotency)).toBe(0);
		// A task closed with a stale view: 409 changed, not kept.
		await h.deps.db.insert(tasks).values({
			id: "00000000-0000-4000-8000-000000000301",
			kind: "callback",
			title: "Call back",
			callId: CALL,
			createdAt: h.deps.clock.now(),
		});
		const [task] = (await h.get("/tasks")).body.tasks.filter(
			(t: Json) => t.id === "00000000-0000-4000-8000-000000000301",
		);
		const stale = await keyed(`/tasks/${task.id}/close`, KEY_B, {
			seen: { updated_at: "2020-01-01T00:00:00.000Z" },
		});
		expect(stale).toMatchObject({ status: 409, body: { error: "changed" } });
		expect(await rows(ownerAgentPhoneIdempotency)).toBe(0);
	});

	test("a task closed from the queue, sent twice, answers closed both times (not 'not open')", async () => {
		await h.deps.db.insert(tasks).values({
			id: "00000000-0000-4000-8000-000000000302",
			kind: "callback",
			title: "Call back",
			callId: CALL,
			createdAt: h.deps.clock.now(),
		});
		const [task] = (await h.get("/tasks")).body.tasks.filter(
			(t: Json) => t.id === "00000000-0000-4000-8000-000000000302",
		);
		const body = { seen: { updated_at: task.updated_at } };
		const one = await keyed(`/tasks/${task.id}/close`, KEY_A, body);
		const two = await keyed(`/tasks/${task.id}/close`, KEY_A, body);
		expect(one.body).toEqual({ closed: true });
		expect(two).toMatchObject({
			status: 200,
			body: { closed: true },
			replay: true,
		});
		// Without the key the second would have been refused.
		expect((await h.post(`/tasks/${task.id}/close`, body)).status).toBe(409);
	});

	test("an alert acknowledged twice with one key: the replay says first: true, as the first did", async () => {
		await h.deps.db.insert(tasks).values({
			id: "00000000-0000-4000-8000-000000000303",
			kind: "urgent",
			title: "Water coming in",
			callId: CALL,
			createdAt: h.deps.clock.now(),
		});
		const [alert] = await h.deps.db
			.insert(ownerAlerts)
			.values({
				kind: "emergency",
				callId: CALL,
				taskId: "00000000-0000-4000-8000-000000000303",
			})
			.returning();
		const one = await keyed(`/alerts/${alert?.id}/ack`, KEY_A);
		const two = await keyed(`/alerts/${alert?.id}/ack`, KEY_A);
		expect(one.body).toEqual({ acknowledged: true, first: true });
		expect(two.body).toEqual({ acknowledged: true, first: true });
		expect(two.replay).toBe(true);
	});

	test("a draft message sent twice with one key waits for approval once", async () => {
		const before = await rows(outboundMessages);
		const body = { channel: "sms", body: "On my way, ten minutes." };
		const one = await keyed(`/inbox/${CONTACT}/draft`, KEY_A, body);
		const two = await keyed(`/inbox/${CONTACT}/draft`, KEY_A, body);
		expect(one.body).toMatchObject({
			state: "awaiting_approval",
			body: "On my way, ten minutes.",
		});
		// The replay record keeps no words: the replayed answer is the same but for them.
		const { body: _words, ...rest } = one.body as Record<string, unknown>;
		expect(two.body).toEqual(rest);
		expect(two.replay).toBe(true);
		const [kept] = await h.deps.db.select().from(ownerAgentPhoneIdempotency);
		expect(kept?.response).not.toContain("ten minutes");
		expect(await rows(outboundMessages)).toBe(before + 1);
		const [row] = await h.deps.db
			.select()
			.from(outboundMessages)
			.where(eq(outboundMessages.body, "On my way, ten minutes."));
		expect(row?.status).toBe("pending_approval");
	});

	test("a job photo sent again with a new multipart boundary is kept once", async () => {
		const one = await keyedForm(`/jobs/${JOB}/photos`, KEY_A, JPEG, {
			stage: "after",
		});
		const two = await keyedForm(`/jobs/${JOB}/photos`, KEY_A, JPEG, {
			stage: "after",
		});
		expect(one.boundary).not.toBe(two.boundary);
		expect(one.body).toEqual({ job_id: JOB, photo_id: expect.any(String) });
		expect(two.body).toEqual(one.body);
		expect(two.replay).toBe(true);
		expect(await rows(jobPhotos)).toBe(1);
		expect(readdirSync(jobFolder)).toHaveLength(1);
		// Another photo under the same key is a reuse, refused.
		const other = await keyedForm(`/jobs/${JOB}/photos`, KEY_A, PNG, {
			stage: "after",
		});
		expect(other.body.error).toBe("key_reused");
		expect(await rows(jobPhotos)).toBe(1);
	});

	test("stock taken in twice with one key makes one proposal", async () => {
		const before = await rows(stockItems);
		const one = await keyedForm("/stock/intake", KEY_A, PNG, {
			words: "Old cedar door",
		});
		const two = await keyedForm("/stock/intake", KEY_A, PNG, {
			words: "Old cedar door",
		});
		expect(one.status).toBe(200);
		expect(two.body).toEqual(one.body);
		expect(await rows(stockItems)).toBe(before + 1);
	});

	test("while the first request runs the second is told to wait; one that never finished is 'unsure', never done again", async () => {
		const device = (await h.deps.db.select().from(ownerAgentPhoneIdempotency))
			.length;
		expect(device).toBe(0);
		// The first claimed the key and is still at work (or the computer stopped in the middle).
		await keyed(`/jobs/${JOB}/notes`, KEY_B, { text: "seed a row" });
		const [seeded] = await h.deps.db.select().from(ownerAgentPhoneIdempotency);
		if (seeded === undefined) throw new Error("no row");
		const fingerprintOf = async (text: string) => {
			await h.deps.db.delete(ownerAgentPhoneIdempotency);
			await keyed(`/jobs/${JOB}/notes`, KEY_A, { text });
			const [r] = await h.deps.db.select().from(ownerAgentPhoneIdempotency);
			await h.deps.db.delete(ownerAgentPhoneIdempotency);
			await h.deps.db.delete(ownerJobNotes);
			return r?.requestSha256 ?? "";
		};
		const sha = await fingerprintOf("Half saved.");
		await h.deps.db.insert(ownerAgentPhoneIdempotency).values({
			deviceId: seeded.deviceId,
			key: KEY_A,
			route: "POST /m/v1/jobs/:id/notes",
			requestSha256: sha,
			state: "running",
			createdAt: h.deps.clock.now(),
		});
		const waiting = await keyed(`/jobs/${JOB}/notes`, KEY_A, {
			text: "Half saved.",
		});
		expect(waiting).toMatchObject({
			status: 409,
			body: { error: "in_progress" },
		});
		h.deps.clock.set(new Date(h.deps.clock.now().getTime() + RUNNING_MS + 1));
		const unsure = await keyed(`/jobs/${JOB}/notes`, KEY_A, {
			text: "Half saved.",
		});
		expect(unsure).toMatchObject({ status: 409, body: { error: "unsure" } });
		expect(await rows(ownerJobNotes)).toBe(0);
	});

	test("FL-332: a 5xx keeps the claim (part may be written), so a retry is never done twice; a 4xx drops it", async () => {
		const at = {
			device_id: "",
			route: "POST /m/v1/jobs/:id/notes",
			request_sha256: "a".repeat(64),
		};
		await keyed(`/jobs/${JOB}/notes`, KEY_B, { text: "seed a device" });
		const [seeded] = await h.deps.db.select().from(ownerAgentPhoneIdempotency);
		if (seeded === undefined) throw new Error("no row");
		at.device_id = seeded.deviceId;
		expect(await claimKey(h.deps, { ...at, key: KEY_A })).toEqual({
			kind: "claimed",
		});
		await finishKey(h.deps, {
			device_id: at.device_id,
			key: KEY_A,
			status: 500,
			body: "{}",
		});
		expect(await claimKey(h.deps, { ...at, key: KEY_A })).toEqual({
			kind: "in_progress",
		});
		h.deps.clock.set(new Date(h.deps.clock.now().getTime() + RUNNING_MS + 1));
		expect(await claimKey(h.deps, { ...at, key: KEY_A })).toEqual({
			kind: "unsure",
		});

		const refused = { ...at, key: "refused-key-0123456789" };
		expect(await claimKey(h.deps, refused)).toEqual({ kind: "claimed" });
		await finishKey(h.deps, {
			device_id: at.device_id,
			key: refused.key,
			status: 422,
			body: "{}",
		});
		expect(await claimKey(h.deps, refused)).toEqual({ kind: "claimed" });
	});

	test("FL-332 / review B1: a job photo refused before any write (no folder yet) frees its key, so Retry works", async () => {
		const off = await harness({ photos: new FsPhotoStore(folder) });
		try {
			await seed(off.deps);
			const first = await keyedForm(
				`/jobs/${JOB}/photos`,
				KEY_A,
				JPEG,
				{},
				off,
			);
			expect(first.status).toBe(503);
			expect(first.body).toMatchObject({ error: "photos_off" });
			expect(
				await off.deps.db.select().from(ownerAgentPhoneIdempotency),
			).toHaveLength(0);
			// The same key again is judged afresh (here: still no folder), never "in_progress" or "unsure".
			const again = await keyedForm(
				`/jobs/${JOB}/photos`,
				KEY_A,
				JPEG,
				{},
				off,
			);
			expect(again.status).toBe(503);
		} finally {
			await off.close();
		}
	});

	test("FL-332 / review D1: a stock intake refused after its item was written keeps the key, so a retry never proposes a second item", async () => {
		// No stock photo folder: the item is proposed, then the photo is refused.
		const off = await harness({ job_photos: new FolderPhotoStore(jobFolder) });
		try {
			await seed(off.deps);
			const itemCount = async () =>
				(await off.deps.db.select({ n: count() }).from(stockItems))[0]?.n ?? 0;
			const before = await itemCount();
			const first = await keyedForm(
				"/stock/intake",
				KEY_A,
				JPEG,
				{ words: "Oak door" },
				off,
			);
			expect(first.status).toBeGreaterThanOrEqual(400);
			expect(await itemCount()).toBe(before + 1);
			const again = await keyedForm(
				"/stock/intake",
				KEY_A,
				JPEG,
				{ words: "Oak door" },
				off,
			);
			expect(again.status).toBe(409);
			expect(await itemCount()).toBe(before + 1);
		} finally {
			await off.close();
		}
	});

	test("finishKey: 'nothing' frees even a 5xx; 'some' keeps even a 4xx", async () => {
		await keyed(`/jobs/${JOB}/notes`, KEY_B, { text: "seed a device" });
		const [seeded] = await h.deps.db.select().from(ownerAgentPhoneIdempotency);
		if (seeded === undefined) throw new Error("no row");
		const at = {
			device_id: seeded.deviceId,
			route: "POST /m/v1/jobs/:id/notes",
			request_sha256: "b".repeat(64),
		};
		const k1 = "finish-key-nothing-000001";
		await claimKey(h.deps, { ...at, key: k1 });
		await finishKey(h.deps, {
			device_id: at.device_id,
			key: k1,
			status: 503,
			body: "{}",
			written: "nothing",
		});
		expect(await claimKey(h.deps, { ...at, key: k1 })).toEqual({
			kind: "claimed",
		});
		const k2 = "finish-key-some-00000002";
		await claimKey(h.deps, { ...at, key: k2 });
		await finishKey(h.deps, {
			device_id: at.device_id,
			key: k2,
			status: 422,
			body: "{}",
			written: "some",
		});
		expect(await claimKey(h.deps, { ...at, key: k2 })).toEqual({
			kind: "in_progress",
		});
	});

	test("keys are forgotten after seven days", async () => {
		await keyed(`/jobs/${JOB}/notes`, KEY_A, { text: "Seven days." });
		h.deps.clock.set(new Date(h.deps.clock.now().getTime() + KEEP_MS + 1));
		// Another key's claim sweeps the old one; the old key is then a new request.
		await keyed(`/jobs/${JOB}/notes`, KEY_B, { text: "Later." });
		expect(
			(await h.deps.db.select().from(ownerAgentPhoneIdempotency)).map(
				(r) => r.key,
			),
		).toEqual([KEY_B]);
	});

	test("without a key, nothing changes: the routes answer as before and nothing is kept", async () => {
		expect(
			(await h.post(`/jobs/${JOB}/notes`, { text: "Plain." })).status,
		).toBe(201);
		expect(await rows(ownerAgentPhoneIdempotency)).toBe(0);
	});
});
