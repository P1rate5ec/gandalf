// Routines (D-156): confirmed by the exact read-back, made due by the clock once (also after the
// computer was off), carried out by the owner server as an owner-agent task, and never sending
// anything on their own.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	contacts,
	outboundMessages,
	ownerAgentEvents,
	ownerAgentTasks,
	ownerRoutineRuns,
	ownerRoutines,
} from "../../../src/db/schema.js";
import { OwnerDay } from "../../../src/owner/day.js";
import type { OwnerRunner } from "../../../src/owner/runner.js";
import { draftMessage } from "../../../src/services/owner/crm_acts.js";
import {
	collectRuns,
	startDueRuns,
	taskRequest,
} from "../../../src/services/owner/routine_runs.js";
import { fireDueRoutines } from "../../../src/services/recurring/fire.js";
import {
	deleteRoutine,
	getRoutine,
	listRoutines,
	pauseRoutine,
	proposeFromParts,
	proposeFromWords,
	resumeRoutine,
	routineHistory,
	runRoutineNow,
	saveRoutine,
} from "../../../src/services/recurring/routines.js";
import {
	answer,
	createRunner,
	delegate,
	finished,
	openApproval,
	RoleLlm,
	until,
} from "../owner/support.js";
import {
	auditActions,
	createTestDeps,
	SCHEDULING_CONFIG,
	TEST_CARD,
	type TestDeps,
} from "../services/support.js";

// START is Monday 2030-01-07 15:00 UTC, 10:00 in Toronto.
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const CONTACT = "00000000-0000-4000-8000-0000000000c1";

let deps: TestDeps;
let runner: OwnerRunner | undefined;
beforeEach(async () => {
	deps = await createTestDeps(SCHEDULING_CONFIG);
});
afterEach(async () => {
	await runner?.close();
	runner = undefined;
	await deps.close();
});

async function save(words: string) {
	const p = proposeFromWords(deps, words);
	if (!p.ok) throw new Error(p.error.code);
	const saved = await saveRoutine(deps, {
		schedule: p.value.schedule,
		instruction: p.value.instruction,
		read_back_sha256: p.value.read_back_sha256,
		via: "owner_phone",
	});
	if (!saved.ok) throw new Error(saved.error.code);
	return saved.value.routine;
}

const runs = () => deps.db.select().from(ownerRoutineRuns);

describe("proposing and confirming", () => {
	test("the read-back, the question and the first run", () => {
		const p = proposeFromWords(
			deps,
			"every Monday at 8, check unpaid invoices and tell me",
		);
		expect(p).toMatchObject({
			ok: true,
			value: {
				schedule: { kind: "weekly", days: [1], time: "08:00" },
				timezone: "America/Toronto",
				read_back:
					"Every Monday at 8:00 AM Toronto time: check unpaid invoices and tell me.",
				question:
					"Every Monday at 8:00 AM Toronto time: check unpaid invoices and tell me. Save?",
			},
		});
		// Monday 10:00 has passed 8:00: next Monday, 13:00 UTC.
		if (p.ok)
			expect(p.value.first_run_at.toISOString()).toBe(
				"2030-01-14T13:00:00.000Z",
			);
	});

	test("not understood: a plain question, nothing stored", async () => {
		const p = proposeFromWords(deps, "every Monday at 4, check invoices");
		expect(p).toMatchObject({
			ok: false,
			error: { code: "not_understood", reason: "ambiguous_time" },
		});
		expect(await listRoutines(deps)).toEqual([]);
	});

	test("a model's structure passes the same gate", () => {
		expect(
			proposeFromParts(deps, {
				schedule: { kind: "weekly", days: [1], time: "8am" },
				instruction: "x",
			}),
		).toMatchObject({ ok: false, error: { reason: "not_a_schedule" } });
		expect(
			proposeFromParts(deps, {
				schedule: { kind: "monthly_day", day: 31, time: "08:00" },
				instruction: "x",
			}),
		).toMatchObject({ ok: false, error: { reason: "day_not_in_every_month" } });
	});

	test("no business time zone: refused, never assumed", async () => {
		const bare = await createTestDeps({});
		try {
			expect(
				proposeFromWords(bare, "every Monday at 8, check invoices"),
			).toMatchObject({ ok: false, error: { code: "timezone_unknown" } });
		} finally {
			await bare.close();
		}
	});

	test("stored only for the exact words shown", async () => {
		const p = proposeFromWords(deps, "every Monday at 8, check invoices");
		if (!p.ok) throw new Error("parse");
		const other = await saveRoutine(deps, {
			schedule: { ...p.value.schedule, time: "09:00" },
			instruction: p.value.instruction,
			read_back_sha256: p.value.read_back_sha256,
			via: "owner_phone",
		});
		expect(other).toMatchObject({ ok: false, error: { code: "changed" } });
		expect(await listRoutines(deps)).toEqual([]);
		const saved = await saveRoutine(deps, {
			schedule: p.value.schedule,
			instruction: p.value.instruction,
			read_back_sha256: p.value.read_back_sha256.toUpperCase(),
			via: "owner_phone",
		});
		expect(saved).toMatchObject({
			ok: true,
			value: {
				routine: {
					state: "active",
					read_back: "Every Monday at 8:00 AM Toronto time: check invoices.",
					next_run_at: new Date("2030-01-14T13:00:00.000Z"),
					last_run: null,
				},
			},
		});
		expect(await auditActions(deps.db)).toContain("owner_routine_created");
	});

	test("a card number never reaches the stored words", async () => {
		const r = await save(`every Monday at 8, charge card ${TEST_CARD} again`);
		expect(r.instruction).not.toContain("1111 1111");
		expect(r.read_back).not.toContain("1111 1111");
	});
});

describe("the clock", () => {
	test("due once at its time, then the next one", async () => {
		const r = await save("every weekday at 4pm send me tomorrow's visits");
		expect(r.next_run_at?.toISOString()).toBe("2030-01-07T21:00:00.000Z");
		expect(await fireDueRoutines(deps)).toMatchObject({ fired: 0 });
		deps.clock.advance(6 * HOUR); // 21:00 UTC, 4 PM Toronto
		expect(await fireDueRoutines(deps)).toMatchObject({ fired: 1, folded: 0 });
		expect(await fireDueRoutines(deps)).toMatchObject({ fired: 0, folded: 0 });
		const [run] = await runs();
		expect(run).toMatchObject({
			state: "due",
			trigger: "schedule",
			missed: 0,
			dueAt: new Date("2030-01-07T21:00:00.000Z"),
		});
		expect((await getRoutine(deps, r.id))?.next_run_at?.toISOString()).toBe(
			"2030-01-08T21:00:00.000Z",
		);
	});

	test("missed while the computer was off: one run on wake, not one per day", async () => {
		const r = await save("every day at 8 am, read me the day");
		// Off for ten days.
		deps.clock.advance(10 * DAY);
		expect(await fireDueRoutines(deps)).toMatchObject({ fired: 1 });
		const all = await runs();
		expect(all).toHaveLength(1);
		expect(all[0]?.missed).toBe(9);
		expect(all[0]?.dueAt.toISOString()).toBe("2030-01-08T13:00:00.000Z");
		// The next is the first one after now (Thursday 2030-01-17 10:00 Toronto): Friday 8 AM.
		expect((await getRoutine(deps, r.id))?.next_run_at?.toISOString()).toBe(
			"2030-01-18T13:00:00.000Z",
		);
	});

	test("due again while the last run waits: folded into it, not queued twice", async () => {
		await save("every day at 8 am, read me the day");
		deps.clock.advance(DAY);
		await fireDueRoutines(deps);
		deps.clock.advance(DAY);
		expect(await fireDueRoutines(deps)).toMatchObject({ fired: 0, folded: 1 });
		const all = await runs();
		expect(all).toHaveLength(1);
		expect(all[0]?.missed).toBe(1);
	});

	test("paused routines are not due; resumed ones skip what passed", async () => {
		const r = await save("every day at 8 am, read me the day");
		expect(await pauseRoutine(deps, r.id)).toMatchObject({
			ok: true,
			value: { routine: { state: "paused", next_run_at: null } },
		});
		expect(await pauseRoutine(deps, r.id)).toMatchObject({
			ok: false,
			error: { code: "already" },
		});
		deps.clock.advance(3 * DAY);
		expect(await fireDueRoutines(deps)).toMatchObject({ fired: 0 });
		const back = await resumeRoutine(deps, r.id);
		expect(back).toMatchObject({
			ok: true,
			value: { routine: { state: "active" } },
		});
		if (back.ok)
			expect(back.value.routine.next_run_at?.toISOString()).toBe(
				"2030-01-11T13:00:00.000Z",
			);
		expect(await runs()).toEqual([]);
	});

	test("an unreadable zone pauses the routine instead of guessing", async () => {
		const r = await save("every day at 8 am, read me the day");
		await deps.db
			.update(ownerRoutines)
			.set({ timezone: "Mars/Base" })
			.where(eq(ownerRoutines.id, r.id));
		deps.clock.advance(DAY);
		expect(await fireDueRoutines(deps)).toMatchObject({ paused: 1, fired: 0 });
		expect((await getRoutine(deps, r.id))?.state).toBe("paused");
	});

	test("one pass takes a bounded number and says there is more", async () => {
		await save("every day at 8 am, one");
		await save("every day at 8 am, two");
		await save("every day at 8 am, three");
		deps.clock.advance(DAY);
		expect(await fireDueRoutines(deps, 2)).toMatchObject({
			fired: 2,
			more: true,
		});
		expect(await fireDueRoutines(deps, 2)).toMatchObject({
			fired: 1,
			more: false,
		});
	});
});

describe("run now, delete, history", () => {
	test("run now: one at a time; the schedule does not move", async () => {
		const r = await save("every Monday at 8, check invoices");
		const now = await runRoutineNow(deps, r.id);
		expect(now).toMatchObject({
			ok: true,
			value: { run: { trigger: "run_now", state: "due" } },
		});
		expect(await runRoutineNow(deps, r.id)).toMatchObject({
			ok: false,
			error: { code: "running" },
		});
		expect((await getRoutine(deps, r.id))?.next_run_at?.toISOString()).toBe(
			"2030-01-14T13:00:00.000Z",
		);
		expect(await routineHistory(deps, r.id)).toHaveLength(1);
		expect(await runRoutineNow(deps, "nope")).toMatchObject({
			ok: false,
			error: { code: "not_found" },
		});
	});

	test("delete: gone from the list; a waiting run is called off", async () => {
		const r = await save("every Monday at 8, check invoices");
		await runRoutineNow(deps, r.id);
		expect(await deleteRoutine(deps, r.id)).toMatchObject({ ok: true });
		expect(await listRoutines(deps)).toEqual([]);
		expect(await getRoutine(deps, r.id)).toBeUndefined();
		expect((await runs())[0]).toMatchObject({ state: "cancelled" });
		expect(await deleteRoutine(deps, r.id)).toMatchObject({
			ok: false,
			error: { code: "not_found" },
		});
	});
});

describe("the owner server carries runs out", () => {
	test("no model: the run stays due and runs once a model is there", async () => {
		const r = await save(
			"every Monday at 8, check unpaid invoices and tell me",
		);
		await runRoutineNow(deps, r.id);
		await new OwnerDay({ deps, pages_open: () => 0 }).tick();
		expect((await runs())[0]?.state).toBe("due");
		expect(
			(await deps.db.select().from(ownerAgentTasks)).filter(
				(t) => t.source === "recurring",
			),
		).toEqual([]);

		const llm = new RoleLlm({
			orchestrator: ["You have 2 unpaid invoices, CAD 1,200.00 in all."],
		});
		runner = createRunner(deps, llm);
		const day = new OwnerDay({ deps, pages_open: () => 0, runner });
		await day.tick();
		const [task] = (await deps.db.select().from(ownerAgentTasks)).filter(
			(t) => t.source === "recurring",
		);
		expect(task?.request).toContain("check unpaid invoices and tell me");
		await finished(deps, String(task?.id));
		await day.tick();
		const [run] = await runs();
		expect(run).toMatchObject({
			state: "done",
			result: "You have 2 unpaid invoices, CAD 1,200.00 in all.",
			taskId: task?.id,
		});
		const events = await deps.db.select().from(ownerAgentEvents);
		expect(
			events.filter((e) => e.kind === "routine_result").map((e) => e.speak),
		).toEqual(["Your routine ran: check unpaid invoices and tell me."]);
		expect((await getRoutine(deps, r.id))?.last_run).toMatchObject({
			state: "done",
		});
		// Collected once.
		await day.tick();
		expect(
			(await deps.db.select().from(ownerAgentEvents)).filter(
				(e) => e.kind === "routine_result",
			),
		).toHaveLength(1);
	});

	test("never auto-sends: a send waits for the owner as a draft, and a no sends nothing", async () => {
		await deps.db.insert(contacts).values({
			id: CONTACT,
			fullName: "Pat Example",
			phoneE164: "+14165550123",
		});
		const drafted = await draftMessage(deps, {
			contact_id: CONTACT,
			channel: "sms",
			body: "Your invoice is overdue.",
			idempotency_key: "seed",
		});
		if (!drafted.ok) throw new Error("draft");
		const message_id = drafted.value.message_id;
		const r = await save("every Monday at 8, chase unpaid invoices by text");
		deps.clock.advance(7 * DAY);
		expect(await fireDueRoutines(deps)).toMatchObject({ fired: 1 });

		runner = createRunner(
			deps,
			new RoleLlm({
				orchestrator: [
					...delegate("chaser", ["draft_message", "outgoing_release"]),
					"done",
				],
				chaser: [
					{
						calls: [
							{
								name: "draft_message",
								args: {
									contact_id: CONTACT,
									channel: "sms",
									body: "Reminder: invoice 12 is due.",
								},
							},
							{ name: "outgoing_release", args: { message_id } },
						],
					},
					"ok",
				],
			}),
		);
		expect(await startDueRuns(deps, runner)).toBe(1);
		const approval = await openApproval(deps);
		expect(approval.action).toBe("outgoing_release");
		await until("the run to wait", async () => {
			await collectRuns(deps);
			return (await runs())[0]?.state === "waiting_approval";
		});
		const statuses = async () =>
			(await deps.db.select().from(outboundMessages)).map((m) => m.status);
		expect(await statuses()).toEqual(["pending_approval", "pending_approval"]);

		await answer(deps, approval, "decline");
		const [task] = (await deps.db.select().from(ownerAgentTasks)).filter(
			(t) => t.source === "recurring",
		);
		await finished(deps, String(task?.id));
		await collectRuns(deps);
		expect((await runs())[0]?.state).toBe("done");
		expect(await statuses()).toEqual(["pending_approval", "pending_approval"]);
		expect((await getRoutine(deps, r.id))?.state).toBe("active");
	});

	test("a paused routine's waiting run is called off, not started", async () => {
		const r = await save("every day at 8 am, read me the day");
		deps.clock.advance(DAY);
		await fireDueRoutines(deps);
		await pauseRoutine(deps, r.id);
		runner = createRunner(deps, new RoleLlm({ orchestrator: ["x"] }));
		expect(await startDueRuns(deps, runner)).toBe(0);
		expect((await runs())[0]).toMatchObject({ state: "cancelled" });
	});

	test("the task's words say it runs late and once", () => {
		const words = taskRequest({
			read_back: "Every day at 8:00 AM Toronto time: read me the day.",
			instruction: "read me the day",
			timezone: "America/Toronto",
			due_at: new Date("2030-01-08T13:00:00Z"),
			now: new Date("2030-01-17T15:00:00Z"),
			missed: 9,
			trigger: "schedule",
		});
		expect(words).toContain("It was due 2030-01-08 at 8:00 AM Toronto time");
		expect(words).toContain("9 earlier runs were missed");
		expect(words).toContain("never send it yourself");
	});
});

describe("the briefing", () => {
	test("says what routines did and what waits, in code's words", async () => {
		const { buildBriefing } = await import(
			"../../../src/services/owner_day/briefing.js"
		);
		const quiet = await buildBriefing(deps, "briefing");
		expect(quiet.words).not.toContain("Routines:");
		const r = await save(
			"every Monday at 8, check unpaid invoices and tell me",
		);
		await runRoutineNow(deps, r.id);
		runner = createRunner(deps, new RoleLlm({ orchestrator: ["All paid."] }));
		await startDueRuns(deps, runner);
		const [task] = (await deps.db.select().from(ownerAgentTasks)).filter(
			(t) => t.source === "recurring",
		);
		await finished(deps, String(task?.id));
		await collectRuns(deps);
		const made = await buildBriefing(deps, "briefing");
		expect(made.figures).toMatchObject({
			routines_ran: 1,
			routines_waiting: 0,
		});
		expect(made.words).toContain(
			"Routines: 1 ran. Their answers are in Routines.",
		);
	});
});
