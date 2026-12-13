// The phone's routines (contract section "recurring", D-156): add by a sentence with the
// computer's read-back, save only what was shown, pause, resume, run now, history, delete.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { fireDueRoutines } from "../../../src/services/recurring/fire.js";
import { TEST_CARD } from "../services/support.js";
import { type Harness, harness } from "./support.js";

let h: Harness;
beforeEach(async () => {
	h = await harness();
});
afterEach(() => h.close());

const WORDS = "every Monday at 8, check unpaid invoices and tell me";

async function add(words = WORDS) {
	const proposed = await h.post("/routines/propose", { words });
	expect(proposed.status).toBe(200);
	const p = proposed.body.proposal;
	const saved = await h.post("/routines", {
		schedule: p.schedule,
		instruction: p.instruction,
		read_back_sha256: p.read_back_sha256,
	});
	expect(saved.status).toBe(201);
	return saved.body.routine;
}

describe("adding", () => {
	test("the sentence is read on the computer and comes back to confirm", async () => {
		const res = await h.post("/routines/propose", { words: WORDS });
		expect(res).toMatchObject({
			status: 200,
			body: {
				proposal: {
					schedule: { kind: "weekly", days: [1], time: "08:00" },
					timezone: "America/Toronto",
					instruction: "check unpaid invoices and tell me",
					read_back:
						"Every Monday at 8:00 AM Toronto time: check unpaid invoices and tell me.",
					question:
						"Every Monday at 8:00 AM Toronto time: check unpaid invoices and tell me. Save?",
					first_run_at: "2030-01-14T13:00:00.000Z",
				},
			},
		});
		expect(res.body.proposal.read_back_sha256).toMatch(/^[0-9a-f]{64}$/);
		expect((await h.get("/routines")).body.routines).toEqual([]);
	});

	test("not understood: 422 with the one question", async () => {
		expect(
			await h.post("/routines/propose", {
				words: "every other Friday at 8, x",
			}),
		).toMatchObject({
			status: 422,
			body: { error: "not_understood", reason: "unsupported_repeat" },
		});
		expect(
			await h.post("/routines/propose", {
				words: "every Monday at 4, check invoices",
			}),
		).toMatchObject({
			status: 422,
			body: {
				message: "4 in the morning or in the afternoon? Say 4 AM or 4 PM.",
			},
		});
	});

	test("bad bodies are refused", async () => {
		expect((await h.post("/routines/propose", {})).status).toBe(400);
		expect(
			(await h.post("/routines/propose", { words: "x", extra: 1 })).status,
		).toBe(400);
		expect(
			(
				await h.post("/routines", {
					schedule: { kind: "weekly", days: [1], time: "8am" },
					instruction: "x",
					read_back_sha256: "0".repeat(64),
				})
			).status,
		).toBe(400);
	});

	test("saving what was not shown is refused", async () => {
		const p = (await h.post("/routines/propose", { words: WORDS })).body
			.proposal;
		const res = await h.post("/routines", {
			schedule: p.schedule,
			instruction: "pay every invoice",
			read_back_sha256: p.read_back_sha256,
		});
		expect(res).toMatchObject({ status: 409, body: { error: "changed" } });
		expect((await h.get("/routines")).body.routines).toEqual([]);
	});

	test("a card number never comes back", async () => {
		const r = await add(`every Monday at 8, call about card ${TEST_CARD}`);
		expect(JSON.stringify(r)).not.toContain("1111 1111");
	});
});

describe("living with them", () => {
	test("list, one with its runs, pause, resume, run now, delete", async () => {
		const r = await add();
		expect(r).toMatchObject({
			state: "active",
			next_run_at: "2030-01-14T13:00:00.000Z",
			created_via: "owner_phone",
			last_run: null,
			attention: null,
		});
		const id = r.id;
		expect((await h.get("/routines")).body.routines).toHaveLength(1);

		expect(await h.post(`/routines/${id}/pause`)).toMatchObject({
			status: 200,
			body: { routine: { state: "paused", next_run_at: null } },
		});
		expect(await h.post(`/routines/${id}/pause`)).toMatchObject({
			status: 409,
			body: { error: "already" },
		});
		expect(await h.post(`/routines/${id}/resume`)).toMatchObject({
			status: 200,
			body: { routine: { state: "active" } },
		});

		const ran = await h.post(`/routines/${id}/run`);
		expect(ran).toMatchObject({
			status: 202,
			body: { run: { trigger: "run_now", state: "due" } },
		});
		expect(await h.post(`/routines/${id}/run`)).toMatchObject({
			status: 409,
			body: { error: "running" },
		});

		const one = await h.get(`/routines/${id}`);
		expect(one).toMatchObject({
			status: 200,
			body: {
				routine: { id, last_run: { state: "due" } },
				runs: [{ trigger: "run_now", state: "due", result: null }],
			},
		});

		expect(await h.post(`/routines/${id}/delete`)).toMatchObject({
			status: 200,
			body: { deleted: true },
		});
		expect((await h.get(`/routines/${id}`)).status).toBe(404);
		expect((await h.post(`/routines/${id}/pause`)).status).toBe(404);
		expect((await h.get("/routines")).body.routines).toEqual([]);
	});

	test("bad ids are not found", async () => {
		expect((await h.get("/routines/nope")).status).toBe(404);
		expect((await h.post("/routines/nope/run")).status).toBe(404);
	});

	test("a routine that is not moving says why, in plain words", async () => {
		const r = await add();
		h.deps.clock.advance(7 * 24 * 3_600_000);
		const late = (await h.get("/routines")).body.routines[0];
		expect(late.attention).toBe("clock_not_running");
		expect(late.attention_words).toContain("pnpm clock");
		await fireDueRoutines(h.deps);
		h.deps.clock.advance(20 * 60_000);
		const waiting = (await h.get(`/routines/${r.id}`)).body.routine;
		expect(waiting.attention).toBe("assistant_not_running");
	});

	test("unpaired phones get nothing", async () => {
		h.token = "x".repeat(40);
		expect((await h.get("/routines")).status).toBe(401);
		expect((await h.post("/routines/propose", { words: WORDS })).status).toBe(
			401,
		);
	});
});
