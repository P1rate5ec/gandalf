// Lane jobsched (D-185, D-186): a job's checklist and the time worked on it, from the owner's
// phone. Owner world only. The lines a phone may send again from its offline queue (a line added,
// a tick, clock in, clock out) take an Idempotency-Key and are never done twice.
import { and, asc, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	auditEvents,
	jobs,
	ownerJobChecklistItems,
	ownerJobChecklistTemplates,
	ownerJobTimeEntries,
} from "../../../src/db/schema.js";
import { deleteContactData } from "../../../src/services/retention.js";
import { TEST_CARD } from "../services/support.js";
import {
	CONTACT,
	type Harness,
	harness,
	JOB,
	type Json,
	OTHER,
	seed,
} from "./support.js";

const JOB_2 = "00000000-0000-4000-8000-0000000000b2";
const NOBODY = "00000000-0000-4000-8000-0000000000b9";
const MIN = 60_000;
const HOUR = 60 * MIN;

let h: Harness;
beforeEach(async () => {
	h = await harness();
	await seed(h.deps);
	await h.deps.db
		.insert(jobs)
		.values({ id: JOB_2, contactId: OTHER, status: "scheduled" });
});
afterEach(async () => {
	await h.close();
});

async function keyed(path: string, key: string, body?: unknown) {
	const res = await h.app.inject({
		method: "POST",
		url: `/m/v1${path}`,
		headers: {
			authorization: `Bearer ${h.token}`,
			"idempotency-key": key,
			...(body === undefined ? {} : { "content-type": "application/json" }),
		},
		...(body === undefined ? {} : { payload: JSON.stringify(body) }),
	});
	return {
		status: res.statusCode,
		body: (res.body === "" ? null : res.json()) as Json,
		replay: res.headers["idempotent-replay"] === "true",
	};
}

const add = async (label: string, job = JOB): Promise<string> => {
	const made = await h.post(`/jobs/${job}/checklist`, { label });
	expect(made.status).toBe(201);
	return made.body.item_id as string;
};
const labels = async (job = JOB): Promise<string[]> =>
	((await h.get(`/jobs/${job}/checklist`)).body.items as Json[]).map(
		(i) => i.label,
	);
const iso = () => h.deps.clock.now().toISOString();

describe("a job's checklist", () => {
	test("FL-390: lines are added in order, ticked, unticked, reordered and removed", async () => {
		const empty = await h.get(`/jobs/${JOB}/checklist`);
		expect(empty.status).toBe(200);
		expect(empty.body).toEqual({
			job_id: JOB,
			job_type: null,
			template: null,
			items: [],
		});

		const a = await add("Set the posts");
		const b = await add("  Hang the gate ");
		const c = await add("Sweep up");
		expect(await labels()).toEqual([
			"Set the posts",
			"Hang the gate",
			"Sweep up",
		]);

		h.deps.clock.advance(5 * MIN);
		const ticked = await h.post(`/jobs/${JOB}/checklist/${b}/tick`, {
			done: true,
		});
		expect(ticked.status).toBe(200);
		expect(ticked.body).toEqual({
			item_id: b,
			job_id: JOB,
			done: true,
			done_at: iso(),
		});
		let list = (await h.get(`/jobs/${JOB}/checklist`)).body.items as Json[];
		expect(list.map((i) => [i.id, i.done, i.done_at])).toEqual([
			[a, false, null],
			[b, true, iso()],
			[c, false, null],
		]);

		const unticked = await h.post(`/jobs/${JOB}/checklist/${b}/tick`, {
			done: false,
		});
		expect(unticked.body.done).toBe(false);
		expect(unticked.body.done_at).toBeNull();

		const moved = await h.post(`/jobs/${JOB}/checklist/order`, {
			item_ids: [c, a, b],
		});
		expect(moved.status).toBe(200);
		expect(await labels()).toEqual([
			"Sweep up",
			"Set the posts",
			"Hang the gate",
		]);

		const gone = await h.post(`/jobs/${JOB}/checklist/${a}/remove`);
		expect(gone.status).toBe(200);
		expect(await labels()).toEqual(["Sweep up", "Hang the gate"]);
		// Kept, out of view: nothing is deleted.
		const rows = await h.deps.db.select().from(ownerJobChecklistItems);
		expect(rows).toHaveLength(3);
		list = (await h.get(`/jobs/${JOB}/checklist`)).body.items as Json[];
		expect(list.map((i) => i.position)).toEqual([0, 1]);
	});

	test("FL-390: a tick keeps the time the phone did it, when it is sent later", async () => {
		const a = await add("Set the posts");
		const then = iso();
		h.deps.clock.advance(3 * HOUR);
		const late = await h.post(`/jobs/${JOB}/checklist/${a}/tick`, {
			done: true,
			at: then,
		});
		expect(late.body.done_at).toBe(then);
		// Never a time that has not come yet.
		const ahead = await h.post(`/jobs/${JOB}/checklist/${a}/tick`, {
			done: true,
			at: new Date(h.deps.clock.now().getTime() + HOUR).toISOString(),
		});
		expect(ahead.status).toBe(422);
	});

	test("FL-390: refusals leave nothing behind", async () => {
		expect((await h.get(`/jobs/${NOBODY}/checklist`)).status).toBe(404);
		expect((await h.get("/jobs/not-a-uuid/checklist")).status).toBe(404);
		expect(
			(await h.post(`/jobs/${NOBODY}/checklist`, { label: "x" })).status,
		).toBe(404);
		expect((await h.post(`/jobs/${JOB}/checklist`, {})).status).toBe(400);
		expect(
			(await h.post(`/jobs/${JOB}/checklist`, { label: "x", more: 1 })).status,
		).toBe(400);
		const card = await h.post(`/jobs/${JOB}/checklist`, {
			label: `Charge ${TEST_CARD}`,
		});
		expect(card.status).toBe(422);
		expect(JSON.stringify(card.body)).not.toContain("4111");
		expect(
			(await h.post(`/jobs/${JOB}/checklist`, { label: "x".repeat(201) }))
				.status,
		).toBe(422);
		expect(await h.deps.db.select().from(ownerJobChecklistItems)).toEqual([]);

		// A line of another job is not this job's.
		const a = await add("Set the posts");
		expect(
			(await h.post(`/jobs/${JOB_2}/checklist/${a}/tick`, { done: true }))
				.status,
		).toBe(404);
		expect((await h.post(`/jobs/${JOB_2}/checklist/${a}/remove`)).status).toBe(
			404,
		);
		// An order that is not exactly the lines shown is refused: the list changed.
		const b = await add("Hang the gate");
		for (const item_ids of [[a], [a, a], [a, b, NOBODY], []])
			expect(
				(await h.post(`/jobs/${JOB}/checklist/order`, { item_ids })).status,
			).toBe(item_ids.length === 0 ? 400 : 409);
		expect(await labels()).toEqual(["Set the posts", "Hang the gate"]);
	});

	test("FL-390: at most 100 lines on one job", async () => {
		const now = h.deps.clock.now();
		await h.deps.db.insert(ownerJobChecklistItems).values(
			Array.from({ length: 100 }, (_, i) => ({
				id: `00000000-0000-4000-8000-0000000c${String(i).padStart(4, "0")}`,
				jobId: JOB,
				label: `Line ${i}`,
				position: i,
				createdAt: now,
				updatedAt: now,
			})),
		);
		const full = await h.post(`/jobs/${JOB}/checklist`, { label: "One more" });
		expect(full.status).toBe(422);
	});

	test("FL-390: erased with the job's contact", async () => {
		await add("Pat's gate code is 4412");
		expect((await deleteContactData(h.deps, CONTACT, "owner")).ok).toBe(true);
		const [row] = await h.deps.db.select().from(ownerJobChecklistItems);
		expect(row?.label).toBe("[deleted]");
	});
});

describe("checklist templates by job type", () => {
	test("FL-391: the owner saves a job's lines for its type and uses them on the next job of that type", async () => {
		await add("Set the posts");
		await add("Hang the gate");
		// No job type on the job: nothing to save under.
		const none = await h.post(`/jobs/${JOB}/checklist/template/save`);
		expect(none.status).toBe(422);
		expect((await h.post(`/jobs/${JOB}/checklist/template/apply`)).status).toBe(
			422,
		);
		expect(await h.deps.db.select().from(ownerJobChecklistTemplates)).toEqual(
			[],
		);

		await h.deps.db.update(jobs).set({ serviceId: "fence" });
		const saved = await h.post(`/jobs/${JOB}/checklist/template/save`);
		expect(saved.status).toBe(200);
		expect(saved.body).toEqual({ job_type: "fence", lines: 2 });

		const next = await h.get(`/jobs/${JOB_2}/checklist`);
		expect(next.body).toMatchObject({
			job_type: "fence",
			template: { lines: 2 },
			items: [],
		});
		await add("Hang the gate", JOB_2);
		const used = await h.post(`/jobs/${JOB_2}/checklist/template/apply`);
		expect(used.status).toBe(200);
		// The line already there is not added twice.
		expect(used.body).toEqual({ job_id: JOB_2, added: 1 });
		expect(await labels(JOB_2)).toEqual(["Hang the gate", "Set the posts"]);
		const again = await h.post(`/jobs/${JOB_2}/checklist/template/apply`);
		expect(again.body.added).toBe(0);

		// Saving again replaces the type's lines (one row per type).
		await add("Sweep up", JOB_2);
		await h.post(`/jobs/${JOB_2}/checklist/template/save`);
		const rows = await h.deps.db.select().from(ownerJobChecklistTemplates);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.labels).toEqual([
			"Hang the gate",
			"Set the posts",
			"Sweep up",
		]);
	});

	test("FL-391: no template is made up: a type nobody saved has none", async () => {
		await h.deps.db.update(jobs).set({ serviceId: "deck" });
		const view = await h.get(`/jobs/${JOB}/checklist`);
		expect(view.body.job_type).toBe("deck");
		expect(view.body.template).toBeNull();
		expect((await h.post(`/jobs/${JOB}/checklist/template/apply`)).status).toBe(
			404,
		);
	});
});

describe("time worked on a job", () => {
	test("FL-393: clock in, a running clock, clock out, and the job's total", async () => {
		const before = await h.get(`/jobs/${JOB}/time`);
		expect(before.status).toBe(200);
		expect(before.body).toEqual({
			job_id: JOB,
			worker: "owner",
			now: iso(),
			running: null,
			running_elsewhere: null,
			total_seconds: 0,
			entries: [],
		});

		const started = iso();
		const inn = await h.post(`/jobs/${JOB}/time/clock-in`, {});
		expect(inn.status).toBe(201);
		expect(inn.body).toMatchObject({ job_id: JOB, started_at: started });
		const entry = inn.body.entry_id as string;

		h.deps.clock.advance(90 * MIN);
		const during = (await h.get(`/jobs/${JOB}/time`)).body;
		expect(during.running).toEqual({ entry_id: entry, started_at: started });
		expect(during.now).toBe(iso());
		expect(during.total_seconds).toBe(0);
		// The other job says where the clock runs.
		expect((await h.get(`/jobs/${JOB_2}/time`)).body.running_elsewhere).toEqual(
			{
				job_id: JOB,
			},
		);

		const out = await h.post(`/jobs/${JOB}/time/clock-out`, {});
		expect(out.status).toBe(200);
		expect(out.body).toEqual({
			entry_id: entry,
			job_id: JOB,
			started_at: started,
			ended_at: iso(),
			seconds: 5400,
		});

		h.deps.clock.advance(HOUR);
		await h.post(`/jobs/${JOB}/time/clock-in`, {});
		h.deps.clock.advance(30 * MIN);
		await h.post(`/jobs/${JOB}/time/clock-out`, {});
		const after = (await h.get(`/jobs/${JOB}/time`)).body;
		expect(after.running).toBeNull();
		expect(after.total_seconds).toBe(5400 + 1800);
		// Newest first; every time is UTC.
		expect(after.entries.map((e: Json) => e.seconds)).toEqual([1800, 5400]);
		expect(after.entries[1]).toEqual({
			id: entry,
			started_at: started,
			ended_at: new Date(Date.parse(started) + 90 * MIN).toISOString(),
			seconds: 5400,
			edited: false,
		});
		expect((await h.get(`/jobs/${JOB_2}/time`)).body.total_seconds).toBe(0);
	});

	test("FL-393: one clock at a time, and no clock out without a clock in", async () => {
		expect((await h.post(`/jobs/${JOB}/time/clock-out`, {})).status).toBe(409);
		expect((await h.post(`/jobs/${JOB}/time/clock-in`, {})).status).toBe(201);
		const twice = await h.post(`/jobs/${JOB}/time/clock-in`, {});
		expect(twice.status).toBe(409);
		const other = await h.post(`/jobs/${JOB_2}/time/clock-in`, {});
		expect(other.status).toBe(409);
		expect(other.body.message).toContain("another job");
		expect((await h.post(`/jobs/${JOB_2}/time/clock-out`, {})).status).toBe(
			409,
		);
		expect(await h.deps.db.select().from(ownerJobTimeEntries)).toHaveLength(1);
		expect((await h.post(`/jobs/${NOBODY}/time/clock-in`, {})).status).toBe(
			404,
		);
		expect((await h.get(`/jobs/${NOBODY}/time`)).status).toBe(404);
	});

	test("FL-393: a clock in and out done offline keep the phone's times; a time ahead or too old is refused", async () => {
		const nine = iso();
		h.deps.clock.advance(4 * HOUR);
		const noon = new Date(Date.parse(nine) + 3 * HOUR).toISOString();
		expect(
			(await h.post(`/jobs/${JOB}/time/clock-in`, { at: nine })).status,
		).toBe(201);
		// Out before in: refused.
		const backwards = await h.post(`/jobs/${JOB}/time/clock-out`, {
			at: new Date(Date.parse(nine) - MIN).toISOString(),
		});
		expect(backwards.status).toBe(422);
		const out = await h.post(`/jobs/${JOB}/time/clock-out`, { at: noon });
		expect(out.body.seconds).toBe(3 * 3600);

		const ahead = new Date(h.deps.clock.now().getTime() + 10 * MIN);
		expect(
			(
				await h.post(`/jobs/${JOB}/time/clock-in`, {
					at: ahead.toISOString(),
				})
			).status,
		).toBe(422);
		const old = new Date(h.deps.clock.now().getTime() - 8 * 24 * HOUR);
		expect(
			(await h.post(`/jobs/${JOB}/time/clock-in`, { at: old.toISOString() }))
				.status,
		).toBe(422);
		expect(
			(await h.post(`/jobs/${JOB}/time/clock-in`, { at: "nine" })).status,
		).toBe(400);
		expect(await h.deps.db.select().from(ownerJobTimeEntries)).toHaveLength(1);
	});

	test("FL-394: the owner corrects an entry; the change and what stood before are in the audit trail", async () => {
		const start = iso();
		const entry = (await h.post(`/jobs/${JOB}/time/clock-in`, {})).body
			.entry_id as string;
		h.deps.clock.advance(2 * HOUR);
		await h.post(`/jobs/${JOB}/time/clock-out`, {});
		const end = iso();
		h.deps.clock.advance(HOUR);

		const fixedEnd = new Date(Date.parse(start) + 90 * MIN).toISOString();
		const fixed = await h.post(`/jobs/${JOB}/time/${entry}/edit`, {
			started_at: start,
			ended_at: fixedEnd,
		});
		expect(fixed.status).toBe(200);
		expect(fixed.body).toEqual({
			id: entry,
			started_at: start,
			ended_at: fixedEnd,
			seconds: 5400,
			edited: true,
		});
		const view = (await h.get(`/jobs/${JOB}/time`)).body;
		expect(view.total_seconds).toBe(5400);
		expect(view.entries[0].edited).toBe(true);

		const trail = await h.deps.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.entityId, entry))
			.orderBy(asc(auditEvents.id));
		expect(trail.map((r) => r.action)).toEqual([
			"job_time.clock_in",
			"job_time.clock_out",
			"job_time.edit",
		]);
		expect(trail[2]?.actorType).toBe("owner");
		expect(trail[2]?.data).toEqual({
			job_id: JOB,
			before: { started_at: start, ended_at: end },
			after: { started_at: start, ended_at: fixedEnd },
		});

		// Refused, and nothing changes: an end before the start, a time ahead, another job's entry.
		for (const body of [
			{ started_at: fixedEnd, ended_at: start },
			{
				started_at: start,
				ended_at: new Date(h.deps.clock.now().getTime() + HOUR).toISOString(),
			},
		])
			expect(
				(await h.post(`/jobs/${JOB}/time/${entry}/edit`, body)).status,
			).toBe(422);
		expect(
			(
				await h.post(`/jobs/${JOB_2}/time/${entry}/edit`, {
					started_at: start,
					ended_at: fixedEnd,
				})
			).status,
		).toBe(404);
		expect(
			(await h.post(`/jobs/${JOB}/time/${entry}/edit`, { started_at: start }))
				.status,
		).toBe(400);
		expect((await h.get(`/jobs/${JOB}/time`)).body.total_seconds).toBe(5400);

		// Removed: out of the total, kept as a row, and audited.
		const gone = await h.post(`/jobs/${JOB}/time/${entry}/remove`);
		expect(gone.status).toBe(200);
		const after = (await h.get(`/jobs/${JOB}/time`)).body;
		expect(after.total_seconds).toBe(0);
		expect(after.entries).toEqual([]);
		expect(await h.deps.db.select().from(ownerJobTimeEntries)).toHaveLength(1);
		const [removal] = await h.deps.db
			.select()
			.from(auditEvents)
			.where(
				and(
					eq(auditEvents.entityId, entry),
					eq(auditEvents.action, "job_time.remove"),
				),
			);
		expect(removal?.data).toMatchObject({
			job_id: JOB,
			before: { started_at: start, ended_at: fixedEnd },
		});
		expect((await h.post(`/jobs/${JOB}/time/${entry}/remove`)).status).toBe(
			404,
		);
	});

	test("FL-394: a running entry's start can be corrected, its end only by clocking out", async () => {
		const entry = (await h.post(`/jobs/${JOB}/time/clock-in`, {})).body
			.entry_id as string;
		h.deps.clock.advance(HOUR);
		const earlier = new Date(
			h.deps.clock.now().getTime() - 2 * HOUR,
		).toISOString();
		const fixed = await h.post(`/jobs/${JOB}/time/${entry}/edit`, {
			started_at: earlier,
			ended_at: null,
		});
		expect(fixed.status).toBe(200);
		expect(fixed.body).toMatchObject({ started_at: earlier, ended_at: null });
		expect((await h.get(`/jobs/${JOB}/time`)).body.running).toEqual({
			entry_id: entry,
			started_at: earlier,
		});
		const closed = await h.post(`/jobs/${JOB}/time/${entry}/edit`, {
			started_at: earlier,
			ended_at: iso(),
		});
		expect(closed.status).toBe(422);
	});
});

describe("sent again from the phone's queue", () => {
	const KEY_A = "jobsched-key-aaaaaaaa-0001";
	const KEY_B = "jobsched-key-bbbbbbbb-0002";
	const KEY_C = "jobsched-key-cccccccc-0003";

	test("FL-395: a line added twice with one key is one line; a tick replays", async () => {
		const one = await keyed(`/jobs/${JOB}/checklist`, KEY_A, {
			label: "Set the posts",
		});
		const two = await keyed(`/jobs/${JOB}/checklist`, KEY_A, {
			label: "Set the posts",
		});
		expect(one.status).toBe(201);
		expect(two.status).toBe(201);
		expect(two.replay).toBe(true);
		expect(two.body).toEqual(one.body);
		expect(await labels()).toEqual(["Set the posts"]);
		// The replay record keeps ids and times, never the line's words.
		expect(JSON.stringify(one.body)).not.toContain("posts");

		const at = iso();
		const item = one.body.item_id as string;
		const tick = { done: true, at };
		const first = await keyed(
			`/jobs/${JOB}/checklist/${item}/tick`,
			KEY_B,
			tick,
		);
		h.deps.clock.advance(HOUR);
		await h.post(`/jobs/${JOB}/checklist/${item}/tick`, { done: false });
		const second = await keyed(
			`/jobs/${JOB}/checklist/${item}/tick`,
			KEY_B,
			tick,
		);
		expect(first.status).toBe(200);
		expect(second.replay).toBe(true);
		// Not done a second time: the later untick stands.
		expect((await h.get(`/jobs/${JOB}/checklist`)).body.items[0].done).toBe(
			false,
		);
	});

	test("FL-395: clock in and clock out sent twice are one entry", async () => {
		const at = iso();
		const one = await keyed(`/jobs/${JOB}/time/clock-in`, KEY_A, { at });
		const two = await keyed(`/jobs/${JOB}/time/clock-in`, KEY_A, { at });
		expect(one.status).toBe(201);
		expect(two.replay).toBe(true);
		expect(two.body).toEqual(one.body);
		h.deps.clock.advance(HOUR);
		const end = iso();
		const out = await keyed(`/jobs/${JOB}/time/clock-out`, KEY_B, { at: end });
		const again = await keyed(`/jobs/${JOB}/time/clock-out`, KEY_B, {
			at: end,
		});
		expect(out.status).toBe(200);
		expect(again.replay).toBe(true);
		expect(await h.deps.db.select().from(ownerJobTimeEntries)).toHaveLength(1);
		expect((await h.get(`/jobs/${JOB}/time`)).body.total_seconds).toBe(3600);
	});

	test("FL-395: reordering, removing, templates and edits are never queued", async () => {
		const item = await add("Set the posts");
		const entry = (await h.post(`/jobs/${JOB}/time/clock-in`, {})).body
			.entry_id as string;
		for (const [path, body] of [
			[`/jobs/${JOB}/checklist/order`, { item_ids: [item] }],
			[`/jobs/${JOB}/checklist/${item}/remove`, undefined],
			[`/jobs/${JOB}/checklist/template/save`, undefined],
			[`/jobs/${JOB}/checklist/template/apply`, undefined],
			[
				`/jobs/${JOB}/time/${entry}/edit`,
				{ started_at: iso(), ended_at: null },
			],
			[`/jobs/${JOB}/time/${entry}/remove`, undefined],
		] as const) {
			const res = await keyed(path, KEY_C, body);
			expect(res.status).toBe(400);
			expect(res.body.error).toBe("not_replayable");
		}
		expect(await labels()).toEqual(["Set the posts"]);
	});
});

test("FL-392: there is no crew or staff record, so the only worker is the owner", async () => {
	const res = await h.post(`/jobs/${JOB}/time/clock-in`, { worker: "Sam" });
	expect(res.status).toBe(400);
	expect((await h.get(`/jobs/${JOB}/time`)).body.worker).toBe("owner");
});

test("an unpaired phone reaches none of it", async () => {
	for (const path of [`/jobs/${JOB}/checklist`, `/jobs/${JOB}/time`]) {
		const res = await h.app.inject({ method: "GET", url: `/m/v1${path}` });
		expect(res.statusCode).toBe(401);
	}
	const res = await h.app.inject({
		method: "POST",
		url: `/m/v1/jobs/${JOB}/time/clock-in`,
		headers: { "content-type": "application/json" },
		payload: "{}",
	});
	expect(res.statusCode).toBe(401);
	expect(await h.deps.db.select().from(ownerJobTimeEntries)).toEqual([]);
});
