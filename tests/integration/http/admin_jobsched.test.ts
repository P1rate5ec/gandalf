// Lane jobsched (D-185, D-186): the desktop job page shows the job's checklist and the time worked
// on it, and the owner changes both there. Times are kept in UTC and shown and typed in the
// business's zone (America/Toronto here: 15:00 UTC is 10:00).
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
	auditEvents,
	jobs,
	ownerJobChecklistItems,
	ownerJobTimeEntries,
} from "../../../src/db/schema.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { CONFIG, customer } from "../office/support.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { buildFixtureLogin, GOOD_AUTH, OWN_ORIGIN } from "./support.js";
import { watchWords } from "./words_watch.js";

const watch = watchWords(6);
const JOB = "00000000-0000-4000-8000-0000000000b1";
const MIN = 60_000;

let deps: TestDeps;
let app: FastifyInstance;
beforeEach(async () => {
	deps = await createTestDeps(CONFIG);
	app = buildAdminApp({ services: deps, login: await buildFixtureLogin() });
	watch(app);
	const { contact_id } = await customer(deps);
	await deps.db
		.insert(jobs)
		.values({ id: JOB, contactId: contact_id, serviceId: "fence" });
});
afterEach(async () => {
	await app.close();
	await deps.close();
});

const page = async (url = `/jobs/${JOB}`) =>
	(
		await app.inject({
			method: "GET",
			url,
			headers: { authorization: GOOD_AUTH },
		})
	).body;
const post = (action: string, fields: Record<string, string> = {}) =>
	app.inject({
		method: "POST",
		url: `/office/${action}`,
		headers: {
			authorization: GOOD_AUTH,
			...OWN_ORIGIN,
			"content-type": "application/x-www-form-urlencoded",
		},
		payload: new URLSearchParams(fields).toString(),
	});
const items = () =>
	deps.db
		.select()
		.from(ownerJobChecklistItems)
		.orderBy(ownerJobChecklistItems.position);

test("FL-390: the job page shows the checklist; the owner adds, ticks, moves and removes lines", async () => {
	expect(await page()).toContain("No lines yet.");
	const added = await post("job-checklist-add", {
		job_id: JOB,
		label: "Set the <b>posts</b>",
	});
	expect(added.statusCode).toBe(303);
	expect(added.headers.location).toBe(`/jobs/${JOB}`);
	await post("job-checklist-add", { job_id: JOB, label: "Hang the gate" });
	let body = await page();
	expect(body).toContain("Set the &lt;b&gt;posts&lt;/b&gt;");
	expect(body).toContain("0 of 2 done");

	const [first, second] = await items();
	expect(
		(
			await post("job-checklist-tick", {
				job_id: JOB,
				item_id: first?.id ?? "",
				done: "yes",
			})
		).statusCode,
	).toBe(303);
	body = await page();
	expect(body).toContain("1 of 2 done");
	expect(body).toContain("Not done after all");

	await post("job-checklist-move", {
		job_id: JOB,
		item_id: second?.id ?? "",
		direction: "up",
	});
	expect((await items()).map((i) => i.label)).toEqual([
		"Hang the gate",
		"Set the <b>posts</b>",
	]);

	await post("job-checklist-remove", { job_id: JOB, item_id: first?.id ?? "" });
	body = await page();
	expect(body).not.toContain("posts");
	expect(body).toContain("0 of 1 done");

	// A card number is refused; another job's line is not found.
	const card = await post("job-checklist-add", {
		job_id: JOB,
		label: "Card 4111 1111 1111 1111",
	});
	expect(card.statusCode).toBe(422);
	expect(card.body).not.toContain("4111 1111");
	expect(
		(
			await post("job-checklist-tick", {
				job_id: "00000000-0000-4000-8000-0000000000b9",
				item_id: second?.id ?? "",
				done: "yes",
			})
		).statusCode,
	).toBe(404);
});

test("FL-391: the lines are saved for the job's type and offered on the next job of that type", async () => {
	await post("job-checklist-add", { job_id: JOB, label: "Set the posts" });
	expect(await page()).toContain("Save these lines for every fence job");
	expect(
		(await post("job-checklist-template-save", { job_id: JOB })).statusCode,
	).toBe(303);
	const NEXT = "00000000-0000-4000-8000-0000000000b2";
	const [first] = await deps.db.select().from(jobs);
	await deps.db.insert(jobs).values({
		id: NEXT,
		contactId: first?.contactId ?? "",
		serviceId: "fence",
	});
	expect(await page(`/jobs/${NEXT}`)).toContain(
		"Add the 1 line saved for fence jobs",
	);
	const used = await post("job-checklist-template-apply", { job_id: NEXT });
	expect(used.headers.location).toBe(`/jobs/${NEXT}`);
	const body = await page(`/jobs/${NEXT}`);
	expect(body).toContain("Set the posts");
	expect(body).not.toContain("Add the 1 line saved");
});

test("FL-393: clock in and out on the job page; the total and each time in the business's zone", async () => {
	let body = await page();
	expect(body).toContain("No time recorded yet.");
	expect(body).toContain("Clock in");
	expect((await post("job-clock-in", { job_id: JOB })).statusCode).toBe(303);
	body = await page();
	expect(body).toContain("The clock is running");
	expect(body).toContain("Clock out");
	deps.clock.advance(90 * MIN);
	expect((await post("job-clock-out", { job_id: JOB })).headers.location).toBe(
		`/jobs/${JOB}`,
	);
	body = await page();
	expect(body).toContain("1 h 30 min");
	// Started 15:00 UTC, which the page shows as 10:00 in Toronto, never as 15:00.
	expect(body).toContain("10:00");
	expect(body).toContain("11:30");
	expect(body.replace(/datetime="[^"]*"/g, "")).not.toContain("15:00");
	const [entry] = await deps.db.select().from(ownerJobTimeEntries);
	expect(entry?.startedAt.toISOString()).toBe("2030-01-07T15:00:00.000Z");
	// A second clock out is refused in words.
	const twice = await post("job-clock-out", { job_id: JOB });
	expect(twice.statusCode).toBe(422);
	expect(twice.body).toContain("not running");
});

test("FL-394: the owner corrects an entry in the business's own time; the trail keeps both", async () => {
	await post("job-clock-in", { job_id: JOB });
	deps.clock.advance(120 * MIN);
	await post("job-clock-out", { job_id: JOB });
	const [entry] = await deps.db.select().from(ownerJobTimeEntries);
	const id = entry?.id ?? "";
	expect(await page()).toContain(`/time-entries/${id}`);
	const form = await page(`/time-entries/${id}`);
	expect(form).toContain('value="2030-01-07 10:00"');
	expect(form).toContain('value="2030-01-07 12:00"');

	const fixed = await post("job-time-edit", {
		job_id: JOB,
		entry_id: id,
		started: "2030-01-07 10:15",
		ended: "2030-01-07 11:00",
	});
	expect(fixed.statusCode).toBe(303);
	expect(fixed.headers.location).toBe(`/jobs/${JOB}`);
	const [after] = await deps.db.select().from(ownerJobTimeEntries);
	expect(after?.startedAt.toISOString()).toBe("2030-01-07T15:15:00.000Z");
	expect(after?.endedAt?.toISOString()).toBe("2030-01-07T16:00:00.000Z");
	const body = await page();
	expect(body).toContain("45 min");
	expect(body).toContain("Corrected");
	const [trail] = await deps.db
		.select()
		.from(auditEvents)
		.where(eq(auditEvents.action, "job_time.edit"));
	expect(trail?.data).toEqual({
		job_id: JOB,
		before: {
			started_at: "2030-01-07T15:00:00.000Z",
			ended_at: "2030-01-07T17:00:00.000Z",
		},
		after: {
			started_at: "2030-01-07T15:15:00.000Z",
			ended_at: "2030-01-07T16:00:00.000Z",
		},
	});

	// Not a time, or an end before the start: refused, nothing changes.
	for (const [started, ended] of [
		["ten past", "2030-01-07 11:00"],
		["2030-01-07 11:30", "2030-01-07 11:00"],
	])
		expect(
			(
				await post("job-time-edit", {
					job_id: JOB,
					entry_id: id,
					started: started ?? "",
					ended: ended ?? "",
				})
			).statusCode,
		).toBe(422);
	const [same] = await deps.db.select().from(ownerJobTimeEntries);
	expect(same?.startedAt.toISOString()).toBe("2030-01-07T15:15:00.000Z");

	expect(
		(await post("job-time-remove", { job_id: JOB, entry_id: id })).statusCode,
	).toBe(303);
	expect(await page()).toContain("No time recorded yet.");
	expect(
		(
			await app.inject({
				method: "GET",
				url: `/time-entries/${id}`,
				headers: { authorization: GOOD_AUTH },
			})
		).statusCode,
	).toBe(404);
});

test("FL-392: the job page says only the owner's time is recorded", async () => {
	expect(await page()).toContain("Your own time only");
});
