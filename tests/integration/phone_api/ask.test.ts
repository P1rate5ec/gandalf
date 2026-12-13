// Ask, the assistant's approvals from the phone (decided as owner_phone), stop, events, and pairing over HTTP.
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, expect, test } from "vitest";
import {
	appointments,
	auditEvents,
	ownerAgentApprovals,
	ownerAgentPhonePairingCodes,
	ownerAgentTasks,
} from "../../../src/db/schema.js";
import { proposeApproval } from "../../../src/services/owner/agent_approvals.js";
import { createTask } from "../../../src/services/owner/agent_tasks.js";
import { createPairingCode } from "../../../src/services/owner/phone_pairing.js";
import { createRunner, delegate, RoleLlm, until } from "../owner/support.js";
import { TEST_CARD } from "../services/support.js";
import {
	CONTACT,
	type Harness,
	harness,
	type Json,
	KEY,
	random,
	seed,
} from "./support.js";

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
	const { code } = await createPairingCode(h.deps, random, KEY);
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
			expect.objectContaining({
				id: `question:${q.id}`,
				kind: "question",
				detail: "Which gate?",
				link: { tab: "ask", id: q.id },
			}),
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

/** The phone's hash rule: SHA-256 of exactly the bytes in `payload`, as UTF-8. */
const shaOf = (text: string) =>
	createHash("sha256").update(text, "utf8").digest("hex");

/**
 * A live request waiting on one approval, then a second approval proposed in the same run with
 * the given words (the agent's tools clean their arguments; this puts awkward bytes on record).
 */
async function awkwardApproval(payload_text: string): Promise<{
	p: Harness;
	id: string;
	shown: Json;
}> {
	const llm = new RoleLlm({
		orchestrator: [...delegate("booker", ["book_appointment"]), "Booked."],
		booker: [{ calls: [{ name: "book_appointment", args }] }, "ok"],
	});
	h = await harness({ runner: (deps) => createRunner(deps, llm) });
	const p = h;
	await seed(p.deps);
	await p.post("/ask", { text: "Book Pat" });
	await until("an approval", async () =>
		((await p.get("/approvals")).body.approvals as Json[]).find(
			(a) => a.kind === "assistant",
		),
	);
	const [first] = await p.deps.db.select().from(ownerAgentApprovals);
	if (first === undefined) throw new Error("no approval");
	const made = await proposeApproval(p.deps, {
		task_id: first.taskId,
		run_id: first.runId,
		tool_call_id: "awkward-1",
		action: first.action,
		payload_text,
		summary: "book a visit",
	});
	if (!made.ok) throw new Error(made.error.code);
	const id = made.value.approval_id;
	const shown = ((await p.get("/approvals")).body.approvals as Json[]).find(
		(a) => a.id === `assistant:${id}`,
	);
	return { p, id, shown };
}

const stateOf = async (p: Harness, id: string) =>
	(
		await p.deps.db
			.select()
			.from(ownerAgentApprovals)
			.where(eq(ownerAgentApprovals.id, id))
	)[0]?.state;

test("assistant approval: the hash is of the bytes shown, with invisible characters made visible", async () => {
	const raw = JSON.stringify({ ...args, purpose: "vi\u200bsit" });
	const { p, id, shown } = await awkwardApproval(raw);
	// Shown with the invisible character spelled out; the hash is of exactly those bytes.
	expect(shown.payload).toContain("\\u{200b}");
	expect(shown.payload).not.toContain("\u200b");
	expect(shown.payload_sha256).toBe(shaOf(shown.payload));
	expect(shown.payload_sha256).not.toBe(shaOf(raw));
	// The hash of the raw words (never shown to the phone) decides nothing.
	expect(
		(
			await p.post(`/approvals/${shown.id}`, {
				answer: "approve",
				shown_sha256: shaOf(raw),
			})
		).body,
	).toEqual({ outcome: "changed" });
	expect(await stateOf(p, id)).toBe("open");
	expect(
		(
			await p.post(`/approvals/${shown.id}`, {
				answer: "approve",
				shown_sha256: shown.payload_sha256,
			})
		).body,
	).toEqual({ outcome: "approved" });
	expect(await stateOf(p, id)).toBe("approved");
});

test("assistant approval holding a card number: shown redacted, hashed as shown, never approved from the phone", async () => {
	const raw = JSON.stringify({ ...args, purpose: `visit, card ${TEST_CARD}` });
	const { p, id, shown } = await awkwardApproval(raw);
	expect(shown.payload).not.toContain(TEST_CARD);
	expect(shown.payload_sha256).toBe(shaOf(shown.payload));
	const yes = await p.post(`/approvals/${shown.id}`, {
		answer: "approve",
		shown_sha256: shown.payload_sha256,
	});
	expect(yes).toMatchObject({ status: 409, body: { error: "holds_card" } });
	expect(await stateOf(p, id)).toBe("open");
	// A stale hash is `changed`, and nothing is decided.
	expect(
		(
			await p.post(`/approvals/${shown.id}`, {
				answer: "decline",
				shown_sha256: "f".repeat(64),
			})
		).body,
	).toEqual({ outcome: "changed" });
	expect(await stateOf(p, id)).toBe("open");
	expect(
		(
			await p.post(`/approvals/${shown.id}`, {
				answer: "decline",
				shown_sha256: shown.payload_sha256,
			})
		).body,
	).toEqual({ outcome: "declined" });
	expect(await stateOf(p, id)).toBe("declined");
});

// Review m6: the phone's requests are told apart from the owner page's in the record.
// Review m4: stop-everything says what stopped here and what waits on another process.
test("a phone request is recorded as owner_phone; stop-everything counts here and elsewhere", async () => {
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
	const p = h;
	// Nothing live: nothing stopped, nothing pending.
	expect((await p.post("/stop-everything")).body).toEqual({
		stopped: true,
		stopped_here: 0,
		pending_elsewhere: 0,
	});
	const asked = await p.post("/ask", { text: "think hard" });
	await until(
		"running",
		async () =>
			(await p.get(`/ask/${asked.body.task_id}`)).body.state === "running",
	);
	const [mine] = await p.deps.db
		.select()
		.from(ownerAgentTasks)
		.where(eq(ownerAgentTasks.id, asked.body.task_id));
	expect(mine?.source).toBe("owner_phone");
	// A task the owner server's runner holds (another process).
	const elsewhere = await createTask(p.deps, {
		request: "on the computer",
		source: "assistant_page",
		runner_id: "the-owner-server",
	});
	expect((await p.post("/stop-everything")).body).toEqual({
		stopped: true,
		stopped_here: 1,
		pending_elsewhere: 1,
	});
	const [other] = await p.deps.db
		.select()
		.from(ownerAgentTasks)
		.where(eq(ownerAgentTasks.id, elsewhere));
	// Asked to stop; its own runner ends it at its next heartbeat.
	expect(other?.stopRequestedAt).not.toBeNull();
	release();
	await until(
		"stopped",
		async () =>
			(await p.get(`/ask/${asked.body.task_id}`)).body.state === "stopped",
	);
});

// Review M2: the yes is decided only if the approval on record is still the one shown.
test("assistant approval changed on record after it was shown: changed, never approved", async () => {
	const raw = JSON.stringify({ ...args, purpose: "visit" });
	const { p, id, shown } = await awkwardApproval(raw);
	await p.deps.db
		.update(ownerAgentApprovals)
		.set({ payloadText: JSON.stringify({ ...args, purpose: "demolish" }) })
		.where(eq(ownerAgentApprovals.id, id));
	expect(
		(
			await p.post(`/approvals/${shown.id}`, {
				answer: "approve",
				shown_sha256: shown.payload_sha256,
			})
		).body,
	).toEqual({ outcome: "changed" });
	expect(await stateOf(p, id)).toBe("open");
});

// Review m7: a refusal that is not about the words is not reported as "the words changed".
test("assistant approval whose record fails its integrity check: refused, not changed", async () => {
	const raw = JSON.stringify({ ...args, purpose: "visit" });
	const { p, id, shown } = await awkwardApproval(raw);
	await p.deps.db
		.update(ownerAgentApprovals)
		.set({ payloadHash: "0".repeat(64) })
		.where(eq(ownerAgentApprovals.id, id));
	expect(
		await p.post(`/approvals/${shown.id}`, {
			answer: "approve",
			shown_sha256: shown.payload_sha256,
		}),
	).toEqual({ status: 200, body: { outcome: "refused" } });
	expect(await stateOf(p, id)).toBe("open");
});

const pairOver = (p: Harness, body: unknown) =>
	p.app.inject({
		method: "POST",
		url: "/m/v1/pair",
		headers: { "content-type": "application/json" },
		payload: JSON.stringify(body),
	});

// Review m5: a long name is the phone's mistake, a 400, and never one of the five tries.
test("pair over HTTP with a bad name: 400, and the code is not locked by it", async () => {
	h = await harness();
	const p = h;
	const { code } = await createPairingCode(p.deps, random, KEY);
	for (const device_name of ["x".repeat(61), "x".repeat(120), "   ", ""])
		for (let i = 0; i < 5; i++) {
			const res = await pairOver(p, { code, device_name });
			expect(res.statusCode, device_name).toBe(400);
			expect(res.json().error).toBe("bad_request");
		}
	const codes = await p.deps.db.select().from(ownerAgentPhonePairingCodes);
	for (const c of codes) expect(c.failedAttempts).toBe(0);
	expect(
		(await pairOver(p, { code, device_name: "n".repeat(60) })).statusCode,
	).toBe(200);
});

// Review n4: the phone unpairs itself.
test("POST /unpair revokes the caller's own token, and only it", async () => {
	h = await harness();
	const p = h;
	const { code } = await createPairingCode(p.deps, random, KEY);
	const second = (await pairOver(p, { code, device_name: "Second" })).json();
	const first = p.token;
	const res = await p.post("/unpair");
	expect(res).toEqual({ status: 200, body: { unpaired: true } });
	expect(await p.get("/me")).toMatchObject({
		status: 401,
		body: { error: "unpaired" },
	});
	expect(await p.post("/unpair")).toMatchObject({ status: 401 });
	p.token = second.token;
	expect((await p.get("/me")).body.device_name).toBe("Second");
	expect(first).not.toBe(second.token);
	const audit = await p.deps.db
		.select()
		.from(auditEvents)
		.where(eq(auditEvents.action, "phone_unpaired"));
	expect(audit).toHaveLength(1);
	expect(audit[0]?.data).toEqual({ via: "owner_phone" });
});
