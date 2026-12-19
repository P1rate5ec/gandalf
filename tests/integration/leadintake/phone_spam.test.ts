// Lane leadintake (D-187, D-188; FL-402/FL-403): the phone shows where a lead came from, and from
// a call's screen the owner blocks or unblocks its number. Nothing is deleted.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
	auditEvents,
	blockedNumbers,
	calls,
	leads,
} from "../../../src/db/schema.js";
import { CALL, type Harness, harness, seed } from "../phone_api/support.js";

let h: Harness;
beforeEach(async () => {
	h = await harness();
	await seed(h.deps);
});
afterEach(async () => {
	await h.close();
});

const OTHER_CALL = "00000000-0000-4000-8000-0000000000a9";

test("a lead on the phone says where it came from", async () => {
	expect((await h.get("/leads")).body.leads).toEqual([
		expect.objectContaining({
			call_id: CALL,
			source: "phone",
			source_words: "Phone",
		}),
	]);
});

test("blocking a call's number: the block is kept, an ended call is screened, its lead leaves the list; unblocking brings it back", async () => {
	expect((await h.get(`/calls/${CALL}`)).body.spam).toEqual({
		reason: null,
		words: null,
		blocked: false,
		can_block: true,
	});
	await h.deps.db
		.update(calls)
		.set({ endedAt: h.deps.clock.now() })
		.where(eq(calls.id, CALL));
	const blocked = await h.post(`/calls/${CALL}/block`, {});
	expect(blocked.status).toBe(200);
	expect(blocked.body).toMatchObject({
		blocked: true,
		first: true,
		spam: {
			reason: "blocked_number",
			words: "Spam: a number you blocked.",
			blocked: true,
		},
	});
	expect((await h.post(`/calls/${CALL}/block`, {})).body.first).toBe(false);
	expect(await h.deps.db.select().from(blockedNumbers)).toHaveLength(1);
	expect((await h.get("/leads")).body.leads).toEqual([]);
	const listed = (await h.get("/calls")).body.calls.find(
		(c: { id: string }) => c.id === CALL,
	);
	expect(listed.spam).toBe("blocked_number");
	// Nothing was deleted.
	expect(await h.deps.db.select().from(leads)).toHaveLength(1);

	const unblocked = await h.post(`/calls/${CALL}/unblock`, {});
	expect(unblocked.body).toMatchObject({
		blocked: false,
		first: true,
		spam: { reason: null, blocked: false },
	});
	const [row] = await h.deps.db.select().from(blockedNumbers);
	expect(row?.unblockedAt).not.toBeNull();
	expect((await h.get("/leads")).body.leads).toHaveLength(1);
	const actions = (await h.deps.db.select().from(auditEvents)).map(
		(a) => a.action,
	);
	expect(actions).toEqual(
		expect.arrayContaining(["number_blocked", "number_unblocked"]),
	);
});

test("a screened call the owner says is not spam is listed again; the block stays", async () => {
	await h.deps.db
		.update(calls)
		.set({ endedAt: h.deps.clock.now(), spamReason: "spam_phrase" })
		.where(eq(calls.id, CALL));
	expect((await h.get("/leads")).body.leads).toEqual([]);
	const cleared = await h.post(`/calls/${CALL}/not-spam`, {});
	expect(cleared.body).toMatchObject({ cleared: true, first: true });
	expect((await h.get("/leads")).body.leads).toHaveLength(1);
});

test("an urgent call's number is not blocked from it, a call with no number has none, an unknown call is 404", async () => {
	await h.deps.db.update(calls).set({ urgent: true }).where(eq(calls.id, CALL));
	const urgent = await h.post(`/calls/${CALL}/block`, {});
	expect(urgent.status).toBe(409);
	expect(urgent.body.error).toBe("urgent_call");
	expect((await h.get(`/calls/${CALL}`)).body.spam.can_block).toBe(false);
	await h.deps.db.insert(calls).values({
		id: OTHER_CALL,
		direction: "inbound",
		provider: "sim",
		providerCallId: "sim-nonumber",
		startedAt: h.deps.clock.now(),
	});
	expect((await h.post(`/calls/${OTHER_CALL}/block`, {})).status).toBe(422);
	expect(
		(await h.post("/calls/00000000-0000-4000-8000-00000000ffff/block", {}))
			.status,
	).toBe(404);
	expect(await h.deps.db.select().from(blockedNumbers)).toEqual([]);
});
