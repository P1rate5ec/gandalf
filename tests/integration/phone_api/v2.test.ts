// The v2 routes: calls, contacts, leads, visits, tasks, questions, alerts, messages, office, stock, automations.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FsPhotoStore } from "../../../src/adapters/photo_store/fs.js";
import { FolderPhotoStore } from "../../../src/adapters/photos/folder.js";
import {
	calls,
	callTurns,
	contacts,
	invoices,
	outboundMessages,
	ownerAlerts,
	productRequests,
	stockItems,
	stockPhotos,
	tasks,
	unansweredQuestions,
} from "../../../src/db/schema.js";
import { addPhoto as addJobPhoto } from "../../../src/services/office/photos.js";
import {
	jpegWithMetadata,
	PNG,
	pngWithMetadata,
} from "../../support/photos.js";
import { TEST_CARD } from "../services/support.js";
import {
	CALL,
	CONTACT,
	ESTIMATE,
	type Harness,
	harness,
	INVOICE,
	ITEM,
	JOB,
	PRODUCT,
	seed,
} from "./support.js";

const TASK = "00000000-0000-4000-8000-000000000201";
let h: Harness;
let folder = "";
beforeEach(async () => {
	folder = mkdtempSync(join(tmpdir(), "phone-api-"));
	h = await harness({ photos: new FsPhotoStore(folder) });
	await seed(h.deps);
});
afterEach(async () => {
	await h.close();
	rmSync(folder, { recursive: true, force: true });
});

const SECRET = "GPS-43.6532,-79.3832";

/** A multipart upload with one `photo` and the given fields, as the phone sends it. */
async function upload(
	path: string,
	bytes: Uint8Array,
	fields: Record<string, string> = {},
	on: Harness = h,
) {
	const form = new FormData();
	for (const [name, value] of Object.entries(fields)) form.append(name, value);
	form.append("photo", new Blob([new Uint8Array(bytes)]), "photo");
	const req = new Request("http://x/", { method: "POST", body: form });
	const res = await on.app.inject({
		method: "POST",
		url: `/m/v1${path}`,
		headers: {
			authorization: `Bearer ${on.token}`,
			"content-type": req.headers.get("content-type") ?? "",
		},
		payload: Buffer.from(await req.arrayBuffer()),
	});
	return { status: res.statusCode, body: res.json() };
}

/** A GET whose answer is read as bytes. */
const raw = (path: string, token = h.token, on: Harness = h) =>
	on.app.inject({
		method: "GET",
		url: `/m/v1${path}`,
		headers: token === "" ? {} : { authorization: `Bearer ${token}` },
	});

describe("calls", () => {
	test("list and detail with the call note; card numbers never leave", async () => {
		const now = h.deps.clock.now();
		await h.deps.db.insert(callTurns).values([
			{
				callId: CALL,
				seq: 1,
				role: "caller",
				kind: "speech",
				text: `my card is ${TEST_CARD}`,
				createdAt: now,
			},
			{
				callId: CALL,
				seq: 2,
				role: "assistant",
				kind: "speech",
				text: "I cannot take a card.",
				createdAt: now,
			},
			{
				callId: CALL,
				seq: 3,
				role: "system",
				kind: "event",
				text: "tool",
				createdAt: now,
			},
		]);
		const list = (await h.get("/calls")).body;
		expect(list.calls).toEqual([
			expect.objectContaining({
				id: CALL,
				direction: "in",
				contact: "Pat Example",
				urgent: false,
				from: "+14165550101",
			}),
		]);
		expect(list.next_before).toBeNull();
		const { body } = await h.get(`/calls/${CALL}`);
		expect(body.note).toEqual({
			left: expect.any(String),
			summary: expect.stringContaining("[card number removed]"),
			ended: false,
		});
		expect(body.turns.map((t: { role: string }) => t.role)).toEqual([
			"caller",
			"assistant",
		]);
		expect(JSON.stringify(body)).not.toContain(TEST_CARD);
		expect(
			(await h.get("/calls/00000000-0000-4000-8000-000000000999")).status,
		).toBe(404);
		expect((await h.get("/calls?before=yesterday")).status).toBe(400);
	});
});

describe("contacts", () => {
	test("list, search, detail, edit name and notes", async () => {
		expect((await h.get("/contacts")).body.contacts).toHaveLength(2);
		expect(
			(await h.get("/contacts?q=pat")).body.contacts.map(
				(c: { id: string }) => c.id,
			),
		).toEqual([CONTACT]);
		const detail = (await h.get(`/contacts/${CONTACT}`)).body;
		expect(detail).toMatchObject({
			id: CONTACT,
			name: "Pat Example",
			address: "12 Cedar Lane",
			notes: null,
		});
		expect(detail.jobs).toHaveLength(1);
		const edited = await h.post(`/contacts/${CONTACT}`, {
			name: "Pat Exampleton",
			notes: "Gate code at the side.",
		});
		expect(edited.body).toMatchObject({
			name: "Pat Exampleton",
			notes: "Gate code at the side.",
		});
		const [row] = await h.deps.db
			.select()
			.from(contacts)
			.where(eq(contacts.id, CONTACT));
		expect(row?.nameVerifiedAt).toBeNull();
		expect(
			(await h.post(`/contacts/${CONTACT}`, { notes: `pay with ${TEST_CARD}` }))
				.status,
		).toBe(422);
		expect((await h.post(`/contacts/${CONTACT}`, {})).status).toBe(400);
		expect(
			(
				await h.post("/contacts/00000000-0000-4000-8000-000000000999", {
					notes: "x",
				})
			).status,
		).toBe(404);
	});
});

test("leads, appointments, unanswered questions", async () => {
	expect((await h.get("/leads")).body.leads).toEqual([
		expect.objectContaining({
			kind: "construction",
			call_id: CALL,
			contact: "Pat Example",
		}),
	]);
	expect((await h.get("/appointments")).body.appointments).toEqual([
		expect.objectContaining({
			status: "booked",
			what: "Measure the deck",
			contact: "Pat Example",
		}),
	]);
	const now = h.deps.clock.now();
	await h.deps.db.insert(unansweredQuestions).values({
		id: "00000000-0000-4000-8000-000000000301",
		kind: "service",
		dedupeKey: "hot tubs",
		label: "hot tubs",
		firstAt: now,
		lastAt: now,
	});
	expect((await h.get("/unanswered")).body.questions).toEqual([
		expect.objectContaining({ kind: "service", label: "hot tubs" }),
	]);
});

test("tasks: list and close; owner alerts: list and acknowledge", async () => {
	await h.deps.db.insert(tasks).values({
		id: TASK,
		kind: "urgent",
		title: "Water coming in",
		callId: CALL,
		createdAt: h.deps.clock.now(),
	});
	const list = (await h.get("/tasks")).body.tasks;
	expect(list[0]).toMatchObject({ id: TASK, kind: "urgent", status: "open" });
	await h.deps.db
		.insert(ownerAlerts)
		.values({ kind: "emergency", callId: CALL, taskId: TASK });
	const alerts = (await h.get("/alerts")).body.alerts;
	expect(alerts).toEqual([
		expect.objectContaining({ kind: "emergency", acknowledged_at: null }),
	]);
	expect((await h.post(`/alerts/${alerts[0].id}/ack`)).body).toEqual({
		acknowledged: true,
		first: true,
	});
	// A close names the version of the task that was shown (its updated_at).
	const seen = { updated_at: list[0].updated_at };
	expect(seen.updated_at).toMatch(/Z$/);
	expect((await h.post(`/tasks/${TASK}/close`)).status).toBe(400);
	await h.deps.db
		.update(tasks)
		.set({
			title: "Water coming in, two rooms",
			updatedAt: new Date(h.deps.clock.now().getTime() + 1000),
		})
		.where(eq(tasks.id, TASK));
	expect(await h.post(`/tasks/${TASK}/close`, { seen })).toMatchObject({
		status: 409,
		body: { error: "changed" },
	});
	expect(
		(await h.deps.db.select().from(tasks).where(eq(tasks.id, TASK)))[0]?.status,
	).toBe("open");
	const fresh = (await h.get("/tasks")).body.tasks.find(
		(t: { id: string }) => t.id === TASK,
	);
	expect(
		(
			await h.post(`/tasks/${TASK}/close`, {
				seen: { updated_at: fresh.updated_at },
			})
		).body,
	).toEqual({ closed: true });
	const done = (await h.get("/tasks")).body.tasks.find(
		(t: { id: string }) => t.id === TASK,
	);
	expect(
		(
			await h.post(`/tasks/${TASK}/close`, {
				seen: { updated_at: done.updated_at },
			})
		).status,
	).toBe(409);
});

test("today: tasks, alerts and callers' unanswered questions, each linked by id, with counts", async () => {
	const now = h.deps.clock.now();
	await h.deps.db.insert(tasks).values({
		id: TASK,
		kind: "urgent",
		title: "Water coming in",
		callId: CALL,
		createdAt: now,
	});
	const [alert] = await h.deps.db
		.insert(ownerAlerts)
		.values({ kind: "emergency", callId: CALL, taskId: TASK })
		.returning();
	const SEEN_TASK = "00000000-0000-4000-8000-000000000202";
	const SEEN_CALL = "00000000-0000-4000-8000-0000000000a2";
	await h.deps.db.insert(calls).values({
		id: SEEN_CALL,
		direction: "inbound",
		provider: "sim",
		providerCallId: "sim-2",
		startedAt: now,
	});
	await h.deps.db.insert(tasks).values({
		id: SEEN_TASK,
		kind: "urgent",
		title: "Gas smell",
		status: "done",
		callId: SEEN_CALL,
		createdAt: now,
	});
	const acked = (
		await h.deps.db
			.insert(ownerAlerts)
			.values({
				kind: "emergency",
				callId: SEEN_CALL,
				taskId: SEEN_TASK,
				acknowledgedAt: now,
				acknowledgedBy: "owner",
			})
			.returning()
	)[0];
	const QUESTION = "00000000-0000-4000-8000-000000000302";
	await h.deps.db.insert(unansweredQuestions).values({
		id: QUESTION,
		kind: "service",
		dedupeKey: "hot tubs",
		label: "hot tubs",
		firstAt: now,
		lastAt: now,
	});
	const today = (await h.get("/today")).body;
	expect(today.counts).toMatchObject({ alerts: 1, unanswered: 1 });
	const byId = new Map(
		today.needs_you.map((n: { id: string }) => [n.id, n] as const),
	);
	expect(byId.get(`task:${TASK}`)).toMatchObject({
		kind: "callback",
		title: "Water coming in",
		link: { tab: "tasks", id: TASK },
	});
	const callback = (
		today.needs_you as {
			kind: string;
			id: string;
			link: { tab: string; id?: string };
		}[]
	).find((n) => n.kind === "callback" && n.id !== `task:${TASK}`);
	expect(callback?.link).toEqual({
		tab: "tasks",
		id: callback?.id.slice("task:".length),
	});
	expect(byId.get(`alert:${alert?.id}`)).toMatchObject({
		kind: "alert",
		link: { tab: "alerts", id: alert?.id },
		at: expect.stringMatching(/Z$/),
	});
	// An acknowledged alert no longer needs him.
	expect(byId.has(`alert:${acked?.id}`)).toBe(false);
	expect(byId.get(`unanswered:${QUESTION}`)).toMatchObject({
		kind: "unanswered",
		detail: expect.stringContaining("hot tubs"),
		link: { tab: "unanswered", id: QUESTION },
	});
	for (const item of today.needs_you)
		expect(item.link.id).toEqual(expect.any(String));
});

describe("messages the owner writes", () => {
	test("draft waits for a yes; change its words by what was shown", async () => {
		const made = await h.post(`/inbox/${CONTACT}/draft`, {
			channel: "sms",
			body: "On our way.",
		});
		expect(made.body).toEqual({
			approval_id: expect.stringMatching(/^message:/),
			state: "awaiting_approval",
			// The style section (D-155): the words that wait; the style is off by default.
			body: "On our way.",
			styled: false,
		});
		const id = made.body.approval_id.slice("message:".length);
		const [shown] = (await h.get("/approvals")).body.approvals;
		expect(
			(
				await h.post(`/messages/${id}/change`, {
					shown_sha256: "0".repeat(64),
					body: "x",
				})
			).body,
		).toEqual({ outcome: "changed" });
		const changed = await h.post(`/messages/${id}/change`, {
			shown_sha256: shown.payload_sha256,
			body: "Running ten minutes late.",
		});
		expect(changed.body).toMatchObject({ outcome: "changed_words" });
		const [row] = await h.deps.db
			.select()
			.from(outboundMessages)
			.where(eq(outboundMessages.id, id));
		expect(row?.body).toBe("Running ten minutes late.");
		expect(row?.status).toBe("pending_approval");
		expect(
			(
				await h.post(`/inbox/${CONTACT}/draft`, {
					channel: "sms",
					body: `card ${TEST_CARD}`,
				})
			).status,
		).toBe(422);
	});
	test("a draft to a contact without an email is refused", async () => {
		expect(
			(
				await h.post("/inbox/00000000-0000-4000-8000-0000000000c2/draft", {
					channel: "email",
					body: "Hi",
				})
			).body.error,
		).toBe("no_address");
	});
});

describe("office", () => {
	test("estimates: list, detail, a step refused when the version shown is old", async () => {
		const list = (await h.get("/estimates")).body.estimates;
		expect(list[0]).toMatchObject({
			id: ESTIMATE,
			total: { minor: 1_250_000, currency: "CAD" },
		});
		const detail = (await h.get(`/estimates/${ESTIMATE}`)).body;
		expect(detail).toMatchObject({ id: ESTIMATE, version: 1, lines: [] });
		const stale = await h.post(`/estimates/${ESTIMATE}/step`, {
			to: "declined",
			version: 2,
			total_minor: 1_250_000,
			number: detail.number,
		});
		expect(stale).toMatchObject({ status: 409, body: { error: "changed" } });
		expect(
			(
				await h.post(`/estimates/${ESTIMATE}/step`, {
					to: "declined",
					version: 1,
					total_minor: 1_250_000,
					number: detail.number,
				})
			).status,
		).toBe(409);
	});
	test("invoices: detail, a payment in integer minor units, a void refused on a stale total", async () => {
		const inv = (await h.get(`/invoices/${INVOICE}`)).body;
		expect(inv).toMatchObject({
			total: { minor: 250_001, currency: "CAD" },
			balance: { minor: 250_001, currency: "CAD" },
			payments: [],
		});
		expect(
			(
				await h.post(`/invoices/${INVOICE}/payment`, {
					amount: { minor: 10.5, currency: "CAD" },
					method: "cash",
					received_on: "2030-01-07",
					total_minor: 250_001,
					number: inv.number,
				})
			).status,
		).toBe(400);
		expect(
			(
				await h.post(`/invoices/${INVOICE}/payment`, {
					amount: { minor: 1000, currency: "CAD" },
					method: "card",
					received_on: "2030-01-07",
					total_minor: 250_001,
					number: inv.number,
				})
			).status,
		).toBe(400);
		const paid = await h.post(`/invoices/${INVOICE}/payment`, {
			amount: { minor: 1_001, currency: "CAD" },
			method: "cash",
			received_on: "2030-01-07",
			total_minor: 250_001,
			number: inv.number,
		});
		expect(paid.status).toBe(200);
		expect(paid.body.due).toEqual({ minor: 249_000, currency: "CAD" });
		expect((await h.get(`/invoices/${INVOICE}`)).body.payments).toEqual([
			expect.objectContaining({
				amount: { minor: 1_001, currency: "CAD" },
				method: "cash",
			}),
		]);
		// Wrong currency for this invoice.
		expect(
			(
				await h.post(`/invoices/${INVOICE}/payment`, {
					amount: { minor: 1_001, currency: "JPY" },
					method: "cash",
					received_on: "2030-01-07",
					total_minor: 249_000 + 1_001,
					number: inv.number,
				})
			).status,
		).toBe(422);
		expect(
			(
				await h.post(`/invoices/${INVOICE}/void`, {
					total_minor: 1,
					number: inv.number,
				})
			).body.error,
		).toBe("changed");
		expect(
			(await h.post(`/invoices/${INVOICE}/dispute`, { disputed: true })).body,
		).toEqual({ invoice_id: INVOICE });
		expect((await h.get("/invoices")).body.invoices[0]).toMatchObject({
			id: INVOICE,
			disputed: true,
		});
	});
});

test("a payment in a currency whose minor unit is not hundredths is refused, never rescaled", async () => {
	const YEN = "00000000-0000-4000-8000-0000000000d2";
	await h.deps.db.insert(invoices).values({
		id: YEN,
		contactId: CONTACT,
		kind: "final",
		state: "issued",
		title: "Yen invoice",
		currency: "JPY",
		subtotalMinor: 50_000,
		taxStatus: "unknown",
		totalMinor: 50_000,
		dueOn: "2030-02-01",
		dueAt: new Date("2030-02-02T05:00:00Z"),
		issuedAt: new Date("2029-12-20T15:00:00Z"),
	});
	const inv = (await h.get(`/invoices/${YEN}`)).body;
	expect(inv.total).toEqual({ minor: 50_000, currency: "JPY" });
	const paid = await h.post(`/invoices/${YEN}/payment`, {
		amount: { minor: 500, currency: "JPY" },
		method: "cash",
		received_on: "2030-01-07",
		total_minor: 50_000,
		number: inv.number,
	});
	expect(paid).toMatchObject({
		status: 422,
		body: { error: "unsupported_currency" },
	});
	expect((await h.get(`/invoices/${YEN}`)).body.payments).toEqual([]);
});

describe("stock", () => {
	test("an item, with its photos", async () => {
		expect((await h.get(`/stock/${ITEM}`)).body).toMatchObject({
			id: ITEM,
			quantity: { on_hand: 20, held: 0 },
			asking: { minor: 4_599, currency: "CAD" },
			photos: [],
		});
	});
	test("intake from a photo (multipart) makes a proposal with the photo", async () => {
		const form = new FormData();
		form.append("words", "Old cedar door");
		form.append(
			"photo",
			new Blob([new Uint8Array(pngWithMetadata(SECRET))], {
				type: "image/png",
			}),
			"door.png",
		);
		const req = new Request("http://x/", { method: "POST", body: form });
		const res = await h.app.inject({
			method: "POST",
			url: "/m/v1/stock/intake",
			headers: {
				authorization: `Bearer ${h.token}`,
				"content-type": req.headers.get("content-type") ?? "",
			},
			payload: Buffer.from(await req.arrayBuffer()),
		});
		expect(res.statusCode).toBe(200);
		const body = res.json();
		expect(body).toMatchObject({
			item_id: expect.any(String),
			photo_id: expect.any(String),
			state: "proposed",
		});
		const [item] = await h.deps.db
			.select()
			.from(stockItems)
			.where(eq(stockItems.id, body.item_id));
		expect(item?.ownerWords).toBe("Old cedar door");
		expect(
			await h.deps.db
				.select()
				.from(stockPhotos)
				.where(eq(stockPhotos.itemId, body.item_id)),
		).toHaveLength(1);
		// Kept without its metadata: the place and time in it never reach the disk.
		for (const name of readdirSync(join(folder, "photos")))
			expect(readFileSync(join(folder, "photos", name)).includes(SECRET)).toBe(
				false,
			);
		// Bytes that only look like a photo are not kept.
		const fake = await upload("/stock/intake", PNG, { words: "Door" });
		expect(fake).toMatchObject({
			status: 422,
			body: { error: "not_a_photo" },
		});
		const bad = await h.app.inject({
			method: "POST",
			url: "/m/v1/stock/intake",
			headers: {
				authorization: `Bearer ${h.token}`,
				"content-type": "application/json",
			},
			payload: "{}",
		});
		expect(bad.statusCode).toBe(400);
	});
	test("photo bytes: served to the paired phone only, cleaned, never cached", async () => {
		const made = await upload("/stock/intake", pngWithMetadata(SECRET), {
			words: "Old cedar door",
		});
		expect(made.status).toBe(200);
		const { item_id, photo_id } = made.body;
		const got = await raw(`/stock/${item_id}/photos/${photo_id}`);
		expect(got.statusCode).toBe(200);
		expect(got.headers["content-type"]).toBe("image/png");
		expect(got.headers["cache-control"]).toBe("no-store");
		expect(got.rawPayload.subarray(0, 4)).toEqual(PNG.subarray(0, 4));
		expect(got.rawPayload.includes(SECRET)).toBe(false);
		expect((await raw(`/stock/${ITEM}/photos/${photo_id}`)).statusCode).toBe(
			404,
		);
		expect(
			(await raw(`/stock/${item_id}/photos/${photo_id}`, "")).statusCode,
		).toBe(401);
		// Another item's photos are added the same way, cleaned.
		const more = await upload(
			`/stock/${ITEM}/photos`,
			jpegWithMetadata(SECRET),
		);
		expect(more.body).toEqual({ item_id: ITEM, photo_id: expect.any(String) });
		const jpeg = await raw(`/stock/${ITEM}/photos/${more.body.photo_id}`);
		expect(jpeg.headers["content-type"]).toBe("image/jpeg");
		expect(jpeg.rawPayload.includes(SECRET)).toBe(false);
	});
	test("an offer: refused when it changed since it was shown, then held on a yes", async () => {
		const id = "00000000-0000-4000-8000-000000000401";
		await h.deps.db.insert(productRequests).values({
			id,
			productId: PRODUCT,
			quantity: 2,
			kind: "hold",
			unitPriceCents: 4_599,
			currency: "CAD",
			contactId: CONTACT,
		});
		const [req] = (await h.get("/stock/requests")).body.requests;
		expect(req).toMatchObject({
			id,
			status: "pending_owner_approval",
			hold_ends: null,
			quantity: 2,
			unit_price: { minor: 4_599, currency: "CAD" },
			needs_face_id: true,
		});
		const hold_until = new Date(
			h.deps.clock.now().getTime() + 86_400_000,
		).toISOString();
		const stale = await h.post(`/stock/requests/${id}`, {
			answer: "approve",
			hold_until,
			seen: { quantity: 3, unit_price_minor: 4_599, currency: "CAD" },
		});
		expect(stale).toMatchObject({ status: 409, body: { error: "changed" } });
		const yes = await h.post(`/stock/requests/${id}`, {
			answer: "approve",
			hold_until,
			seen: { quantity: 2, unit_price_minor: 4_599, currency: "CAD" },
		});
		expect(yes.body).toEqual({ outcome: "approved", held: 2 });
		// The default list is what waits for a yes; an approved hold is listed by its status.
		expect((await h.get("/stock/requests")).body.requests).toEqual([]);
		const approved = (await h.get("/stock/requests?status=approved")).body
			.requests;
		expect(approved).toEqual([
			expect.objectContaining({
				id,
				status: "approved",
				quantity: 2,
				unit_price: { minor: 4_599, currency: "CAD" },
				hold_ends: hold_until,
			}),
		]);
		expect(
			(await h.get("/stock/requests?status=open")).body.requests.map(
				(r: { id: string }) => r.id,
			),
		).toEqual([id]);
		expect((await h.get("/stock/requests?status=nonsense")).status).toBe(400);
		expect(
			(
				await h.post(`/stock/requests/${id}/cancel`, {
					seen: { quantity: 2, unit_price_minor: 4_599, currency: "CAD" },
				})
			).body,
		).toEqual({ outcome: "cancelled", released: 2 });
		expect(
			(await h.get("/stock/requests?status=cancelled")).body.requests,
		).toEqual([expect.objectContaining({ id, status: "cancelled" })]);
		expect(
			(await h.get("/stock/requests?status=all")).body.requests.map(
				(r: { status: string }) => r.status,
			),
		).toEqual(["cancelled"]);
	});
});

test("automations: try one and run all, into the simulated outbox only", async () => {
	const tried = await h.post("/automations/1/try");
	expect([200, 409]).toContain(tried.status);
	if (tried.status === 200)
		expect(tried.body.note).toContain("nothing was sent");
	const run = await h.post("/automations/run");
	expect(run.body).toMatchObject({
		simulated: expect.any(Number),
		note: "Into the simulated outbox: nothing was sent.",
	});
	expect((await h.post("/automations/99/try")).status).toBe(404);
});

describe("job photos", () => {
	let jobFolder = "";
	let jobs: Harness;
	beforeEach(async () => {
		jobFolder = mkdtempSync(join(tmpdir(), "phone-api-jobs-"));
		jobs = await harness({ job_photos: new FolderPhotoStore(jobFolder) });
		await seed(jobs.deps);
	});
	afterEach(async () => {
		await jobs.close();
		rmSync(jobFolder, { recursive: true, force: true });
	});
	test("upload from the phone, listed on the job, bytes served cleaned", async () => {
		const made = await upload(
			`/jobs/${JOB}/photos`,
			jpegWithMetadata(SECRET),
			{ stage: "before", caption: "Front steps" },
			jobs,
		);
		expect(made.body).toEqual({ job_id: JOB, photo_id: expect.any(String) });
		for (const name of readdirSync(jobFolder))
			expect(readFileSync(join(jobFolder, name)).includes(SECRET)).toBe(false);
		expect((await jobs.get(`/jobs/${JOB}`)).body.photos).toEqual([
			expect.objectContaining({
				id: made.body.photo_id,
				caption: "Front steps",
			}),
		]);
		const got = await raw(
			`/jobs/${JOB}/photos/${made.body.photo_id}`,
			jobs.token,
			jobs,
		);
		expect(got.statusCode).toBe(200);
		expect(got.headers["content-type"]).toBe("image/jpeg");
		expect(got.headers["cache-control"]).toBe("no-store");
		expect(got.rawPayload.includes(SECRET)).toBe(false);
		expect(
			(
				await raw(
					`/jobs/00000000-0000-4000-8000-0000000000b9/photos/${made.body.photo_id}`,
					jobs.token,
					jobs,
				)
			).statusCode,
		).toBe(404);
		expect(
			(await upload(`/jobs/${JOB}/photos`, PNG, {}, jobs)).body.error,
		).toBe("not_a_photo");
		expect(
			(
				await upload(
					`/jobs/${JOB}/photos`,
					jpegWithMetadata(SECRET),
					{ stage: "someday" },
					jobs,
				)
			).status,
		).toBe(422);
	});
	test("a photo kept with its metadata (from the computer) is cleaned when served", async () => {
		const kept = await addJobPhoto(jobs.deps, new FolderPhotoStore(jobFolder), {
			job_id: JOB,
			stage: "during",
			caption: "",
			bytes: pngWithMetadata(SECRET),
		});
		if (!kept.ok) throw new Error(kept.error.message);
		const got = await raw(
			`/jobs/${JOB}/photos/${kept.value.photo_id}`,
			jobs.token,
			jobs,
		);
		expect(got.headers["content-type"]).toBe("image/png");
		expect(got.rawPayload.includes(SECRET)).toBe(false);
	});
	test("without a job photo folder the routes say so", async () => {
		expect(
			(await upload(`/jobs/${JOB}/photos`, jpegWithMetadata(SECRET), {})).body
				.error,
		).toBe("photos_off");
	});
});
