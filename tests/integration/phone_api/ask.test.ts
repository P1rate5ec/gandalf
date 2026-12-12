// Ask, the assistant's approvals from the phone (decided as owner_phone), stop, events, and pairing over HTTP.
import { eq } from "drizzle-orm";
import { afterEach, expect, test } from "vitest";
import { appointments, ownerAgentApprovals } from "../../../src/db/schema.js";
import { createPairingCode } from "../../../src/services/owner/phone_pairing.js";
import { createRunner, delegate, RoleLlm, until } from "../owner/support.js";
import { CONTACT, type Harness, harness, random, seed } from "./support.js";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

const args = {
	contact_id: CONTACT,
	starts_at: "2030-01-08T15:00:00Z",
	purpose: "visit",
};

test("ask, see the approval, approve it from the phone, read the reply", async () => {
	const llm = new RoleLlm({
		orchestrator: [
			...delegate("booker", ["book_appointment"]),
			"The visit is booked.",
		],
		booker: [{ calls: [{ name: "book_appointment", args }] }, "ok"],
	});
	h = await harness({ runner: (deps) => createRunner(deps, llm) });
	const p = h;
	await seed(p.deps);
	const first = (await p.get("/events")).body.last_id;
	const asked = await p.post("/ask", { text: "Book Pat for Tuesday at 10" });
	expect(asked.status).toBe(200);
	expect(asked.body).toEqual({
		task_id: expect.any(String),
		conversation_id: expect.any(String),
	});
	const approval = await until("an approval on the phone", async () => {
		const list = (await p.get("/approvals")).body.approvals as {
			kind: string;
		}[];
		return list.find((a) => a.kind === "assistant");
	});
	expect(approval).toMatchObject({
		kind: "assistant",
		needs_face_id: true,
		payload: expect.stringContaining(CONTACT),
	});
	const shown = approval as unknown as { id: string; payload_sha256: string };
	// Bytes that are not those shown: nothing is decided.
	expect(
		(
			await p.post(`/approvals/${shown.id}`, {
				answer: "approve",
				shown_sha256: "f".repeat(64),
			})
		).body,
	).toEqual({ outcome: "changed" });
	expect(
		(
			await p.post(`/approvals/${shown.id}`, {
				answer: "approve",
				shown_sha256: shown.payload_sha256,
			})
		).body,
	).toEqual({ outcome: "approved" });
	const [row] = await p.deps.db.select().from(ownerAgentApprovals);
	expect(row?.decidedVia).toBe("owner_phone");
	const done = await until("the reply", async () => {
		const task = (await p.get(`/ask/${asked.body.task_id}`)).body;
		return task.state === "done" ? task : undefined;
	});
	expect(done).toMatchObject({
		state: "done",
		reply: "The visit is booked.",
		conversation_id: asked.body.conversation_id,
	});
	for (const step of done.steps) expect(step.at).toMatch(/Z$/);
	expect(
		await p.deps.db
			.select()
			.from(appointments)
			.where(eq(appointments.purpose, "visit")),
	).toHaveLength(1);
	const events = (await p.get(`/events?after=${first}`)).body;
	expect(events.events.length).toBeGreaterThan(0);
	expect(events.last_id).toBe(events.events.at(-1).id);
	expect(
		events.events.some(
			(e: { link?: { tab: string } }) => e.link?.tab === "approve",
		),
	).toBe(true);
});

test("stop a running request", async () => {
	let release: () => void = () => undefined;
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const llm = new RoleLlm({
		orchestrator: [
			async () => {
				await held;
				return "late";
			},
		],
	});
	h = await harness({ runner: (deps) => createRunner(deps, llm) });
	const asked = await h.post("/ask", { text: "think hard" });
	const p = h;
	await until(
		"running",
		async () =>
			(await p.get(`/ask/${asked.body.task_id}`)).body.state === "running",
	);
	expect((await p.post(`/ask/${asked.body.task_id}/stop`)).body).toEqual({
		stopped: true,
	});
	release();
	await until(
		"stopped",
		async () =>
			(await p.get(`/ask/${asked.body.task_id}`)).body.state === "stopped",
	);
});

test("pair over HTTP: the code once, a token that works", async () => {
	h = await harness();
	const { code } = await createPairingCode(h.deps, random);
	const res = await h.app.inject({
		method: "POST",
		url: "/m/v1/pair",
		headers: { "content-type": "application/json" },
		payload: JSON.stringify({ code, device_name: "Second phone" }),
	});
	expect(res.statusCode).toBe(200);
	const body = res.json();
	expect(body).toEqual({
		device_id: expect.any(String),
		token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
	});
	h.token = body.token;
	expect((await h.get("/me")).body).toMatchObject({
		device_id: body.device_id,
		device_name: "Second phone",
	});
	const again = await h.app.inject({
		method: "POST",
		url: "/m/v1/pair",
		headers: { "content-type": "application/json" },
		payload: JSON.stringify({ code, device_name: "Third" }),
	});
	expect(again.statusCode).toBe(403);
});

test("the assistant's question, answered from the phone", async () => {
	const llm = new RoleLlm({
		orchestrator: [
			{ calls: [{ name: "ask_owner", args: { question: "Which gate?" } }] },
			"Thanks.",
		],
	});
	h = await harness({ runner: (deps) => createRunner(deps, llm) });
	const p = h;
	const asked = await p.post("/ask", { text: "Plan the visit" });
	const q = await until(
		"a question",
		async () => (await p.get("/ask/questions")).body.questions[0],
	);
	expect(q).toMatchObject({ question: "Which gate?" });
	expect((await p.get("/today")).body.needs_you).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ kind: "question", detail: "Which gate?" }),
		]),
	);
	expect(
		(await p.post(`/ask/questions/${q.id}`, { answer: "The side gate." })).body,
	).toEqual({ answered: true });
	expect(
		(await p.post(`/ask/questions/${q.id}`, { answer: "again" })).status,
	).toBe(409);
	await until(
		"done",
		async () =>
			(await p.get(`/ask/${asked.body.task_id}`)).body.state === "done",
	);
});
