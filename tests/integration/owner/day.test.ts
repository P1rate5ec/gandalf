// The owner's day: a briefing code builds from rows, reminders and standing tasks that fire once
// by the clock, and a standing task whose gates still ask.
import { createServer } from "node:net";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
	appointments,
	calls,
	contacts,
	leads,
	ownerAgentEvents,
	ownerAgentSchedules,
	ownerAgentTasks,
	tasks,
} from "../../../src/db/schema.js";
import { dayTimes, OwnerDay, sayBriefing } from "../../../src/owner/day.js";
import { buildOwnerApp } from "../../../src/owner/http/app.js";
import type { OwnerRunner } from "../../../src/owner/runner.js";
import { createSurface } from "../../../src/owner/surface.js";
import {
	addReminder,
	addStandingTask,
	cancelSchedule,
	fireSchedule,
	listSchedules,
} from "../../../src/services/owner/agent_schedules.js";
import {
	buildBriefing,
	callLines,
} from "../../../src/services/owner_day/briefing.js";
import { deleteContactData } from "../../../src/services/retention.js";
import { purgeExpiredPersonalData } from "../../../src/services/retention_age.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	type TestDeps,
} from "../services/support.js";
import {
	answer,
	createRunner,
	delegate,
	finished,
	openApproval,
	RoleLlm,
} from "./support.js";
import { toolBench } from "./tool_bench.js";

const CALL = "00000000-0000-4000-8000-00000000ca11";
const CONTACT = "00000000-0000-4000-8000-0000000000c1";
const HOUR = 3_600_000;

let deps: TestDeps;
let runner: OwnerRunner | undefined;
let app: FastifyInstance | undefined;
beforeEach(async () => {
	deps = await createTestDeps(SCHEDULING_CONFIG);
});
afterEach(async () => {
	await app?.close();
	await runner?.close();
	app = undefined;
	runner = undefined;
	await deps.close();
});
const later = (ms: number) => deps.clock.advance(ms);
const spoken = async () =>
	(await deps.db.select().from(ownerAgentEvents)).map((e) => [e.kind, e.speak]);

async function seedDay(): Promise<void> {
	await deps.db.insert(contacts).values({
		id: CONTACT,
		fullName: "Pat Example",
		phoneE164: "+14165550123",
	});
	await deps.db.insert(calls).values([
		{
			id: CALL,
			direction: "inbound",
			provider: "simulator",
			providerCallId: "p1",
			contactId: CONTACT,
			startedAt: new Date("2030-01-07T14:00:00Z"),
			endedAt: new Date("2030-01-07T14:03:00Z"),
			urgent: true,
		},
		{
			direction: "inbound",
			provider: "simulator",
			providerCallId: "p2",
			startedAt: new Date("2030-01-06T20:00:00Z"),
		},
		// Before yesterday in business time: not in the briefing.
		{
			direction: "inbound",
			provider: "simulator",
			providerCallId: "p3",
			startedAt: new Date("2030-01-06T04:59:00Z"),
		},
	]);
	await deps.db.insert(leads).values({
		callId: CALL,
		contactId: CONTACT,
		kind: "construction",
		createdAt: new Date("2030-01-07T14:01:00Z"),
	});
	await deps.db.insert(tasks).values([
		{ callId: CALL, kind: "urgent", title: "Pat Example has a leak" },
		{ kind: "callback", title: "Call back" },
	]);
	await deps.db.insert(appointments).values(
		["2030-01-07T19:00:00Z", "2030-01-08T15:00:00Z"].map((at) => ({
			contactId: CONTACT,
			resourceId: "estimator",
			startsAt: new Date(at),
			endsAt: new Date(new Date(at).getTime() + HOUR),
		})),
	);
}

test("the briefing is code's own figures, in business days, with no name in it", async () => {
	await seedDay();
	const made = await buildBriefing(deps, "briefing");
	expect(made.figures).toMatchObject({
		calls: 2,
		urgent_calls: 1,
		leads: 1,
		urgent_tasks: 1,
		open_tasks: 1,
		visits_today: 1,
		visits_tomorrow: 1,
		approvals_waiting: 0,
	});
	expect(made.visits_today).toEqual(["14:00"]);
	expect(made.words).toContain("2 calls");
	expect(made.words).toContain("at 14:00");
	expect(made.words).not.toMatch(/Pat|416/);
	const evening = await buildBriefing(deps, "debrief");
	expect(evening.figures).toMatchObject({ calls: 1, visits_today: 1 });
	const unknown = await buildBriefing(
		{
			...deps,
			config: {
				...deps.config,
				locale: { ...deps.config.locale, timezone: undefined },
			} as never,
		},
		"briefing",
	);
	expect(unknown.words).toContain("counted in UTC");
});

test("one line for each call, in code's words", async () => {
	await seedDay();
	const [line] = await callLines(deps);
	expect(line).toMatchObject({ call_id: CALL, urgent: true });
	expect(line?.line).toContain("2030-01-07 09:00");
	expect(line?.line).toContain("urgent, construction lead, urgent task");
	expect(line?.line).not.toContain("Pat");
});

test("the assistant's briefing tool has code read the words out", async () => {
	await seedDay();
	const bench = await toolBench(deps);
	expect(bench.gate("morning_briefing", {})).toBe("run");
	const done = await bench.run("morning_briefing");
	expect(done).toMatchObject({ status: "ok", data: { read_out: true } });
	const said = (await spoken()).filter(([kind]) => kind === "briefing");
	expect(said).toEqual([
		["briefing", (await buildBriefing(deps, "briefing")).words],
	]);
});

test("at the set time, only while a page is open, once a business day, also after a restart", async () => {
	let pages = 0;
	const day = () =>
		new OwnerDay({ deps, pages_open: () => pages, briefing_at: "10:30" });
	await day().tick();
	later(31 * 60_000); // 10:31
	await day().tick();
	expect(await spoken()).toEqual([]);
	pages = 1;
	const first = day();
	await Promise.all([first.tick(), first.tick()]);
	await day().tick(); // a new process
	expect((await spoken()).map(([kind]) => kind)).toEqual(["briefing"]);
	later(24 * HOUR);
	await day().tick();
	expect(await spoken()).toHaveLength(2);
	// Opened long after the time: it is asked for, not pushed.
	later(24 * HOUR + 4 * HOUR);
	await day().tick();
	expect(await spoken()).toHaveLength(2);
});

test("the settings are times or a problem by name", () => {
	const problems: string[] = [];
	expect(dayTimes({ OWNER_BRIEFING_AT: "07:30" }, problems)).toEqual({
		briefing_at: "07:30",
	});
	expect(problems).toEqual([]);
	dayTimes({ OWNER_DEBRIEF_AT: "half past six" }, problems);
	expect(problems).toEqual(["OWNER_DEBRIEF_AT is not a time (HH:MM)"]);
});

test("a reminder fires once, also when it was due while the server was off", async () => {
	const past = await addReminder(deps, { text: "x", at: deps.clock.now() });
	expect(past).toMatchObject({ ok: false, error: { code: "in_the_past" } });
	const made = await addReminder(deps, {
		text: "call the lumber yard",
		at: new Date(deps.clock.now().getTime() + HOUR),
	});
	if (!made.ok) throw new Error("not made");
	const day = () => new OwnerDay({ deps, pages_open: () => 0 });
	await day().tick();
	expect(await spoken()).toEqual([]);
	later(3 * HOUR);
	await Promise.all([day().tick(), day().tick()]);
	await day().tick();
	expect(await spoken()).toEqual([
		["reminder", "Reminder, 120 minutes late: call the lumber yard"],
	]);
	expect(await listSchedules(deps)).toEqual([]);
	// A firing that was recorded but not finished does not fire again.
	await deps.db.update(ownerAgentSchedules).set({
		state: "active",
		nextAt: new Date("2030-01-07T16:00:00Z"),
		endedAt: null,
	});
	expect(
		await fireSchedule(deps, made.value.schedule_id, undefined),
	).toBeUndefined();
	expect(await spoken()).toHaveLength(1);
});

test("a standing task starts a normal task, and its gate still asks", async () => {
	await deps.db
		.insert(contacts)
		.values({ id: CONTACT, fullName: "Pat Example" });
	const bench = await toolBench(deps);
	const args = { text: "book Pat a visit", days: [1], time: "11:00" };
	expect(bench.gate("set_standing_task", args)).toBe("approve");
	const made = await bench.run("set_standing_task", args);
	expect(made).toMatchObject({ status: "ok" });
	expect(
		bench.gate("set_reminder", { text: "x", at: "2030-01-09T15:00:00Z" }),
	).toBe("run");

	// No model: it stays due.
	later(2 * HOUR);
	await new OwnerDay({ deps, pages_open: () => 0 }).tick();
	expect(
		(await deps.db.select().from(ownerAgentTasks)).filter(
			(t) => t.source === "schedule",
		),
	).toEqual([]);

	runner = createRunner(
		deps,
		new RoleLlm({
			orchestrator: [...delegate("booker", ["book_appointment"]), "done"],
			booker: [
				{
					calls: [
						{
							name: "book_appointment",
							args: {
								contact_id: CONTACT,
								starts_at: "2030-01-08T15:00:00Z",
								purpose: "visit",
							},
						},
					],
				},
				"ok",
			],
		}),
	);
	const day = new OwnerDay({ deps, pages_open: () => 0, runner });
	await day.tick();
	await day.tick();
	const started = (await deps.db.select().from(ownerAgentTasks)).filter(
		(t) => t.source === "schedule",
	);
	expect(started).toHaveLength(1);
	expect(started[0]?.request).toBe("book Pat a visit");
	const [schedule] = await listSchedules(deps);
	expect(schedule).toMatchObject({ lastTaskId: started[0]?.id });
	// The missed Monday fired once; the next is next Monday at eleven.
	expect(schedule?.nextAt?.toISOString()).toBe("2030-01-14T16:00:00.000Z");
	const approval = await openApproval(deps);
	expect(await deps.db.select().from(appointments)).toEqual([]);
	await answer(deps, approval, "decline");
	const done = await cancelSchedule(deps, String(schedule?.id));
	expect(done.ok).toBe(true);
	await finished(deps, String(started[0]?.id));
	expect(await deps.db.select().from(appointments)).toEqual([]);
});

test("no business time zone: no standing task is made up", async () => {
	const bare = {
		...deps,
		config: {
			...deps.config,
			locale: { ...deps.config.locale, timezone: undefined },
		} as never,
	};
	expect(
		await addStandingTask(bare, {
			text: "x",
			repeat: { days: [1], time: "09:00" },
		}),
	).toMatchObject({ ok: false, error: { code: "timezone_unknown" } });
});

test("asked for by name on the page, the briefing needs no model and starts no task", async () => {
	const port = await new Promise<number>((resolve) => {
		const server = createServer().listen(0, "127.0.0.1", () => {
			const a = server.address();
			server.close(() => resolve(typeof a === "object" && a ? a.port : 0));
		});
	});
	const token = "test-only-".repeat(5);
	const open: number[] = [];
	app = buildOwnerApp({
		host: `127.0.0.1:${port}`,
		token,
		surface: createSurface({ deps, drivers: [] }),
		model: "none",
		ready: async () => true,
		poll_ms: 20,
		brief: (kind) => sayBriefing(deps, kind),
		on_pages: (n) => open.push(n),
	});
	await app.listen({ host: "127.0.0.1", port });
	const origin = `http://127.0.0.1:${port}`;
	const headers = {
		authorization: `Bearer ${token}`,
		origin,
		"content-type": "application/json",
	};
	const stop = new AbortController();
	await fetch(`${origin}/api/events`, { headers, signal: stop.signal });
	expect(open).toEqual([1]);
	const said = await fetch(`${origin}/api/say`, {
		method: "POST",
		headers,
		body: JSON.stringify({
			text: "Give me the morning briefing.",
			source: "voice",
		}),
	});
	expect(await said.json()).toEqual({ briefed: "briefing" });
	expect((await spoken()).map(([kind]) => kind)).toEqual(["briefing"]);
	expect(await deps.db.select().from(ownerAgentTasks)).toEqual([]);
	stop.abort();
});

test("reminders and the day's spoken lines go with the contact, and with age", async () => {
	await seedDay();
	const at = new Date(deps.clock.now().getTime() + HOUR);
	await addReminder(deps, { text: "call pat example back", at });
	await addReminder(deps, { text: "buy nails", at });
	await deleteContactData(deps, CONTACT, "admin");
	const rows = await deps.db.select().from(ownerAgentSchedules);
	expect(rows.map((r) => [r.text, r.state]).sort()).toEqual([
		["[deleted]", "cancelled"],
		["buy nails", "active"],
	]);
	later(2 * HOUR);
	await new OwnerDay({ deps, pages_open: () => 0 }).tick();
	expect(JSON.stringify(await spoken())).toContain("buy nails");
	later(400 * 24 * HOUR);
	await purgeExpiredPersonalData(deps, deps.clock.now());
	expect(JSON.stringify(await spoken())).not.toContain("buy nails");
	expect(
		JSON.stringify(await deps.db.select().from(ownerAgentSchedules)),
	).not.toContain("buy nails");
});
