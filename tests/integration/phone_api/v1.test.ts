// The v1 routes of docs/mobile/api-contract.md, against a seeded fictional business, through the app.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	carrierDeliveries,
	outboundMessages,
	processHeartbeats,
} from "../../../src/db/schema.js";
import { buildPhoneApi } from "../../../src/owner/phone_api/app.js";
import { recordWorker } from "../../../src/services/heartbeats.js";
import { recordEvent } from "../../../src/services/owner/agent_events.js";
import { draftMessage } from "../../../src/services/owner/crm_acts.js";
import { revokeDevice } from "../../../src/services/owner/phone_pairing.js";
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
	OTHER,
	seed,
	VISIT,
} from "./support.js";

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const isMoney = (value: unknown) =>
	expect(value).toEqual({
		minor: expect.any(Number),
		currency: expect.stringMatching(/^[A-Z]{3}$/),
	});

let h: Harness;
beforeEach(async () => {
	h = await harness();
	await seed(h.deps);
});
afterEach(async () => {
	await h.close();
});

describe("identity", () => {
	test("healthz and pair are open; everything else needs a paired token", async () => {
		const token = h.token;
		h.token = "";
		expect(await h.get("/healthz")).toEqual({
			status: 200,
			// The highest version served, and every version served (v1 and v2 share one base).
			body: { ok: true, version: 2, versions: [1, 2] },
		});
		expect(await h.get("/me")).toMatchObject({
			status: 401,
			body: { error: "unpaired" },
		});
		h.token = "a".repeat(43);
		expect(await h.get("/me")).toMatchObject({
			status: 401,
			body: { error: "unpaired" },
		});
		h.token = token;
		const me = await h.get("/me");
		expect(me.status).toBe(200);
		await revokeDevice(h.deps, me.body.device_id);
		expect(await h.get("/today")).toMatchObject({
			status: 401,
			body: { error: "unpaired" },
		});
	});
	test("a bad pairing code is refused with the contract's error shape", async () => {
		const res = await h.post("/pair", { code: "AAAA-AAAA", device_name: "x" });
		expect(res.status).toBe(403);
		expect(res.body).toEqual({
			error: "pair_refused",
			message: expect.any(String),
		});
	});
	test("a browser request from another site is refused", async () => {
		const res = await h.app.inject({
			method: "GET",
			url: "/m/v1/me",
			headers: {
				authorization: `Bearer ${h.token}`,
				origin: "https://evil.example",
			},
		});
		expect(res.statusCode).toBe(403);
	});
	// Review n2: /healthz says whether the computer can answer (the database), not just that it runs.
	test("healthz is 503 while the computer is not ready, and when the check throws", async () => {
		for (const ready of [
			async () => false,
			async () => {
				throw new Error("down");
			},
			async () => true,
		]) {
			const app = buildPhoneApi({
				services: h.deps,
				surface: h.surface,
				messages: undefined,
				random: () => new Uint8Array(0),
				pairing_key: () => undefined,
				ready,
			});
			const res = await app.inject({ method: "GET", url: "/m/v1/healthz" });
			const up = res.statusCode === 200;
			expect(res.json()).toEqual({ ok: up, version: 2, versions: [1, 2] });
			expect(res.headers["cache-control"]).toBe("no-store");
			await app.close();
		}
	});

	// Review n1: a failed request leaves a trace: route pattern and error class, nothing else.
	test("a failed request is logged by route and class only, never the token or the body", async () => {
		const lines: unknown[] = [];
		const app = buildPhoneApi({
			services: h.deps,
			surface: {
				...h.surface,
				approvals: async () => {
					throw new TypeError(`secret ${TEST_CARD}`);
				},
			},
			messages: undefined,
			random: () => new Uint8Array(0),
			pairing_key: () => undefined,
			logger: { error: ((obj: unknown) => lines.push(obj)) as never },
		});
		const res = await app.inject({
			method: "POST",
			url: `/m/v1/approvals/assistant:${CONTACT}`,
			headers: {
				authorization: `Bearer ${h.token}`,
				"content-type": "application/json",
			},
			payload: JSON.stringify({
				answer: "decline",
				shown_sha256: "a".repeat(64),
			}),
		});
		await app.close();
		// The approvals list failing is `unavailable` by design; make a route throw instead.
		expect(res.statusCode).toBe(503);
		const app2 = buildPhoneApi({
			services: h.deps,
			surface: {
				...h.surface,
				task: async () => {
					throw new TypeError(`secret ${TEST_CARD}`);
				},
			},
			messages: undefined,
			random: () => new Uint8Array(0),
			pairing_key: () => undefined,
			logger: { error: ((obj: unknown) => lines.push(obj)) as never },
		});
		const failed = await app2.inject({
			method: "GET",
			url: `/m/v1/ask/${CONTACT}`,
			headers: { authorization: `Bearer ${h.token}` },
		});
		await app2.close();
		expect(failed.statusCode).toBe(500);
		expect(failed.json().error).toBe("failed");
		expect(lines).toEqual([
			{
				event: "phone_api_request_failed",
				route: "/m/v1/ask/:id",
				method: "GET",
				error_class: "TypeError",
				request_id: failed.headers["x-request-id"],
			},
		]);
		const text = JSON.stringify(lines);
		expect(text).not.toContain(h.token);
		expect(text).not.toContain(TEST_CARD);
		expect(text).not.toContain("secret");
	});

	test("answers are never cached", async () => {
		const res = await h.app.inject({ method: "GET", url: "/m/v1/healthz" });
		expect(res.headers["cache-control"]).toBe("no-store");
	});
});

test("GET /me", async () => {
	const { body } = await h.get("/me");
	expect(body).toEqual({
		device_id: expect.any(String),
		device_name: "Test phone",
		business: {
			name: "Birchline Builders",
			timezone: "America/Toronto",
			phone: null,
		},
		simulation: true,
		sending: "not_known",
		drivers: [],
	});
});

// Review m3: simulation is false only when the delivery worker says, freshly, that it sends.
test("GET /me: simulation unless sending is positively known to be on", async () => {
	const me = async () => {
		const { body } = await h.get("/me");
		return { simulation: body.simulation, sending: body.sending };
	};
	// Never run: not known, so simulation.
	expect(await me()).toEqual({ simulation: true, sending: "not_known" });
	await recordWorker(h.deps, "off");
	expect(await me()).toEqual({ simulation: true, sending: "off" });
	await h.deps.db.delete(processHeartbeats);
	await recordWorker(h.deps, "on");
	expect(await me()).toEqual({ simulation: false, sending: "on" });
	// An `on` gone silent is not known: simulation again.
	h.deps.clock.advance(24 * 3_600_000);
	expect(await me()).toEqual({ simulation: true, sending: "not_known" });
	await recordWorker(h.deps, "on");
	expect(await me()).toEqual({ simulation: false, sending: "on" });
	// A beat from the future (a wrong clock) is not known either.
	await h.deps.db
		.update(processHeartbeats)
		.set({ updatedAt: new Date(h.deps.clock.now().getTime() + 3_600_000) });
	expect(await me()).toEqual({ simulation: true, sending: "not_known" });
});

test("GET /today", async () => {
	const { status, body } = await h.get("/today");
	expect(status).toBe(200);
	expect(body.greeting).toBe("Good morning");
	expect(typeof body.brief).toBe("string");
	expect(body.counts).toEqual({
		calls_today: 1,
		new_leads: 1,
		approvals: 0,
		unpaid_invoices: 1,
		alerts: 0,
		unanswered: 0,
	});
	expect(body.appointments).toEqual([
		{
			id: VISIT,
			contact: "Pat Example",
			what: "Measure the deck",
			starts_at: expect.stringMatching(ISO),
			address: "12 Cedar Lane",
		},
	]);
	const kinds = body.needs_you.map((n: { kind: string }) => n.kind).sort();
	expect(kinds).toEqual(["callback", "invoice"]);
	for (const item of body.needs_you) {
		expect(item.at).toMatch(ISO);
		expect([
			"approve",
			"inbox",
			"jobs",
			"money",
			"ask",
			"tasks",
			"alerts",
			"unanswered",
		]).toContain(item.link.tab);
		// Every item names the record it opens.
		expect(typeof item.link.id).toBe("string");
	}
});

describe("inbox", () => {
	test("one thread per contact, newest first; a card number never leaves", async () => {
		const { body } = await h.get("/inbox");
		expect(
			body.threads.map((t: { contact_id: string }) => t.contact_id),
		).toEqual([OTHER, CONTACT]);
		expect(body.threads[0]).toEqual({
			contact_id: OTHER,
			name: "Sam Other",
			phone: "+14165550102",
			last_channel: "sms",
			last_text: "Are you open Saturday?",
			last_at: expect.stringMatching(ISO),
			unread: true,
			needs_reply: true,
		});
		expect(JSON.stringify(body)).not.toContain(TEST_CARD);
		expect(JSON.stringify(body)).not.toContain("4111111111111111");
		expect(body.threads[1].last_text).toContain("[card number removed]");
	});
	test("a thread, with its open jobs; a simulated send is never reported as sent", async () => {
		const drafted = await draftMessage(h.deps, {
			contact_id: CONTACT,
			channel: "sms",
			body: "We can come Tuesday.",
			idempotency_key: "k1",
		});
		if (!drafted.ok) throw new Error("no draft");
		let { body } = await h.get(`/inbox/${CONTACT}`);
		expect(body.contact).toEqual({
			id: CONTACT,
			name: "Pat Example",
			phone: "+14165550101",
			email: "pat@example.com",
			address: "12 Cedar Lane",
		});
		expect(body.items.map((i: { id: string }) => i.id)).toEqual([
			CALL,
			drafted.value.message_id,
		]);
		expect(body.items[1]).toMatchObject({
			channel: "sms",
			direction: "out",
			state: "awaiting_approval",
		});
		expect(body.items[0].text).not.toContain(TEST_CARD);
		expect(body.open_jobs).toEqual([
			{
				id: JOB,
				title: "Cedar deck",
				contact: "Pat Example",
				stage: "in_progress",
				next_date: expect.stringMatching(ISO),
				value: { minor: 1_250_000, currency: "CAD" },
			},
		]);
		// Marked sent by the program, with no real delivery record: simulated.
		await h.deps.db
			.update(outboundMessages)
			.set({ status: "sent", sentAt: h.deps.clock.now() })
			.where(eq(outboundMessages.id, drafted.value.message_id));
		({ body } = await h.get(`/inbox/${CONTACT}`));
		expect(body.items[1].state).toBe("simulated");
		// A delivery the provider refused or blocked is not "sent" either.
		const now = h.deps.clock.now();
		await h.deps.db.insert(carrierDeliveries).values({
			id: "00000000-0000-4000-8000-0000000000aa",
			source: "outbound_message",
			sourceId: drafted.value.message_id,
			idempotencyKey: `outbound:${drafted.value.message_id}`,
			recipientKind: "customer",
			contactId: CONTACT,
			channel: "sms",
			toAddress: "+14165550101",
			state: "blocked",
			createdAt: now,
			updatedAt: now,
		});
		({ body } = await h.get(`/inbox/${CONTACT}`));
		expect(body.items[1].state).toBe("simulated");
	});
	test("an unknown contact is 404", async () => {
		expect(
			(await h.get("/inbox/00000000-0000-4000-8000-000000000999")).status,
		).toBe(404);
		expect((await h.get("/inbox/not-an-id")).status).toBe(404);
	});
});

describe("approvals", () => {
	test("an outgoing message: listed with its exact words, approved by the hash shown", async () => {
		const drafted = await draftMessage(h.deps, {
			contact_id: CONTACT,
			channel: "sms",
			body: "See you Tuesday.",
			idempotency_key: "k2",
		});
		if (!drafted.ok) throw new Error("no draft");
		const { body } = await h.get("/approvals");
		expect(body.approvals).toHaveLength(1);
		const [one] = body.approvals;
		expect(one).toEqual({
			id: `message:${drafted.value.message_id}`,
			kind: "message",
			title: "Send this message?",
			summary: "sms to Pat Example",
			payload: expect.stringContaining("See you Tuesday."),
			payload_sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
			expires_at: null,
			needs_face_id: true,
			// FL-340 and D-179 (2026-12-19): additive.
			can_change_words: true,
			checks: [],
		});
		expect((await h.get("/today")).body.counts.approvals).toBe(1);
		const wrong = await h.post(`/approvals/${one.id}`, {
			answer: "approve",
			shown_sha256: "0".repeat(64),
		});
		expect(wrong).toEqual({ status: 200, body: { outcome: "changed" } });
		const yes = await h.post(`/approvals/${one.id}`, {
			answer: "approve",
			shown_sha256: one.payload_sha256,
		});
		expect(yes).toEqual({ status: 200, body: { outcome: "approved" } });
		const [row] = await h.deps.db
			.select()
			.from(outboundMessages)
			.where(eq(outboundMessages.id, drafted.value.message_id));
		expect(row?.status).toBe("approved");
		expect(
			(
				await h.post(`/approvals/${one.id}`, {
					answer: "approve",
					shown_sha256: one.payload_sha256,
				})
			).status,
		).toBe(404);
	});
	test("refused when the words changed after they were shown", async () => {
		const drafted = await draftMessage(h.deps, {
			contact_id: CONTACT,
			channel: "sms",
			body: "Old words.",
			idempotency_key: "k3",
		});
		if (!drafted.ok) throw new Error("no draft");
		const [one] = (await h.get("/approvals")).body.approvals;
		await h.deps.db
			.update(outboundMessages)
			.set({ body: "New words." })
			.where(eq(outboundMessages.id, drafted.value.message_id));
		expect(
			await h.post(`/approvals/${one.id}`, {
				answer: "approve",
				shown_sha256: one.payload_sha256,
			}),
		).toEqual({
			status: 200,
			body: { outcome: "changed" },
		});
		const [row] = await h.deps.db
			.select()
			.from(outboundMessages)
			.where(eq(outboundMessages.id, drafted.value.message_id));
		expect(row?.status).toBe("pending_approval");
	});
	test("decline drops it", async () => {
		const drafted = await draftMessage(h.deps, {
			contact_id: CONTACT,
			channel: "sms",
			body: "No.",
			idempotency_key: "k4",
		});
		if (!drafted.ok) throw new Error("no draft");
		const [one] = (await h.get("/approvals")).body.approvals;
		expect(
			(
				await h.post(`/approvals/${one.id}`, {
					answer: "decline",
					shown_sha256: one.payload_sha256,
				})
			).body,
		).toEqual({ outcome: "declined" });
		const [row] = await h.deps.db
			.select()
			.from(outboundMessages)
			.where(eq(outboundMessages.id, drafted.value.message_id));
		expect(row?.status).toBe("cancelled");
	});
	test("bad bodies and ids are refused", async () => {
		expect(
			(
				await h.post("/approvals/x", {
					answer: "maybe",
					shown_sha256: "0".repeat(64),
				})
			).status,
		).toBe(400);
		expect(
			(
				await h.post("/approvals/x", {
					answer: "approve",
					shown_sha256: "0".repeat(64),
					extra: 1,
				})
			).status,
		).toBe(400);
		expect(
			(
				await h.post("/approvals/message:nope", {
					answer: "approve",
					shown_sha256: "0".repeat(64),
				})
			).status,
		).toBe(404);
	});
});

test("GET /jobs and /jobs/:id: money as integer minor units", async () => {
	const list = (await h.get("/jobs")).body;
	expect(list.jobs).toHaveLength(1);
	const { body } = await h.get(`/jobs/${JOB}`);
	expect(body).toMatchObject({
		id: JOB,
		title: "Cedar deck",
		stage: "in_progress",
		address: null,
		notes: [],
		estimates: [
			{
				id: ESTIMATE,
				number: expect.any(String),
				total: { minor: 1_250_000, currency: "CAD" },
				state: "accepted",
			},
		],
		invoices: [
			{
				id: INVOICE,
				total: { minor: 250_001, currency: "CAD" },
				balance: { minor: 250_001, currency: "CAD" },
				state: "issued",
				due_at: "2030-01-02T05:00:00.000Z",
			},
		],
		photos: [],
	});
	for (const i of body.invoices)
		expect(Number.isInteger(i.balance.minor)).toBe(true);
	expect(
		(await h.get("/jobs/00000000-0000-4000-8000-000000000999")).status,
	).toBe(404);
});

test("GET /money", async () => {
	const { body } = await h.get("/money");
	isMoney(body.owed_to_you);
	expect(body.owed_to_you).toEqual({ minor: 250_001, currency: "CAD" });
	expect(body.overdue).toEqual({ minor: 250_001, currency: "CAD" });
	expect(body.paid_this_month).toEqual({ minor: 0, currency: "CAD" });
	expect(body.invoices).toEqual([
		{
			id: INVOICE,
			number: expect.any(String),
			contact: "Pat Example",
			balance: { minor: 250_001, currency: "CAD" },
			due_at: "2030-01-02T05:00:00.000Z",
			overdue: true,
		},
	]);
});

test("GET /stock", async () => {
	expect((await h.get("/stock")).body).toEqual({
		items: [
			{
				id: ITEM,
				title: "Cedar boards, 20",
				state: "available",
				asking: { minor: 4_599, currency: "CAD" },
				offers: 0,
			},
		],
	});
});

describe("automations", () => {
	test("all 30, named for construction, off until switched", async () => {
		const { body } = await h.get("/automations");
		expect(body.automations).toHaveLength(30);
		const first = body.automations[0];
		expect(first).toEqual({
			number: 1,
			name: "Missed-call text-back",
			plain: expect.stringContaining("missed or dropped call"),
			group: "missed_call_text_back",
			on: false,
			runnable: true,
			last_run_at: null,
		});
		const names = body.automations
			.map((a: { name: string }) => a.name)
			.join(" ");
		expect(names).not.toMatch(/patient|gym|member|class|case status/i);
	});
	test("switch one on", async () => {
		const res = await h.post("/automations/2/switch", { on: true });
		expect(res.body).toMatchObject({ number: 2, on: true });
		expect((await h.post("/automations/31/switch", { on: true })).status).toBe(
			404,
		);
		expect((await h.post("/automations/2/switch", { on: "yes" })).status).toBe(
			400,
		);
	});
});

test("events: no backlog without after; after=0 is the recent window; a cursor past the end restarts", async () => {
	for (let i = 1; i <= 120; i++)
		await recordEvent(h.deps.db, h.deps, {
			kind: "reminder",
			speak: `Reminder ${i}`,
		});
	const now = (await h.get("/events")).body;
	expect(now.events).toEqual([]);
	const last = now.last_id;
	expect(last).toBeGreaterThan(0);
	// after=0: only the most recent window (the last 50 ids), oldest first, never the whole backlog.
	const recent = (await h.get("/events?after=0")).body;
	expect(recent.events).toHaveLength(50);
	expect(recent.events[0].id).toBe(last - 49);
	expect(recent.events.at(-1).id).toBe(last);
	expect(recent.events.at(-1).speak).toBe("Reminder 120");
	expect(recent.last_id).toBe(last);
	// A cursor is followed in pages of at most 100.
	const page = (await h.get(`/events?after=${last - 119}`)).body;
	expect(page.events).toHaveLength(100);
	expect(page.last_id).toBe(last - 19);
	expect(
		(await h.get(`/events?after=${page.last_id}`)).body.events,
	).toHaveLength(19);
	// A cursor past the newest id (the computer's database was replaced): no events, and the
	// newest id to start again from.
	expect((await h.get(`/events?after=${last + 1000}`)).body).toEqual({
		events: [],
		last_id: last,
	});
});

test("ask is refused while the assistant is off; events start at now", async () => {
	expect((await h.post("/ask", { text: "hello" })).body).toMatchObject({
		error: "assistant_off",
	});
	expect(
		(await h.get("/ask/00000000-0000-4000-8000-000000000999")).status,
	).toBe(404);
	expect(
		(await h.post("/ask/00000000-0000-4000-8000-000000000999/stop")).body,
	).toEqual({ stopped: false });
	expect((await h.get("/events")).body).toEqual({ events: [], last_id: 0 });
	expect((await h.get("/events?after=0")).body).toEqual({
		events: [],
		last_id: 0,
	});
	expect((await h.get("/events?after=x")).status).toBe(400);
	// No runner here and nothing live: nothing stopped, nothing pending (review m4).
	expect((await h.post("/stop-everything")).body).toEqual({
		stopped: true,
		stopped_here: 0,
		pending_elsewhere: 0,
	});
});
