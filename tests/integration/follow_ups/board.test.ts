import { afterEach, describe, expect, test } from "vitest";
import {
	functionsBoard,
	simulateFunction,
} from "../../../src/services/follow_ups/board.js";
import { playScenario } from "../../../src/services/follow_ups/scenarios.js";
import { addCall, addVisit } from "./records.js";
import {
	approved,
	completedJob,
	contactWith,
	createWorld,
	DAY,
	must,
	on,
	outbox,
	sentFor,
	type World,
} from "./support.js";

/* The functions board: nothing is shown as working without a row or a call behind it. */

let w: World;
afterEach(async () => {
	await w?.close();
});

const board = () => functionsBoard(w.deps, { now: w.now() });
const row = async (number: number) =>
	(await board()).find((r) => r.number === number);

describe("an empty system", () => {
	test("thirty rows, every switch off, none working, each naming what it waits for", async () => {
		w = await createWorld();
		const rows = await board();
		expect(rows.map((r) => r.number)).toEqual(
			Array.from({ length: 30 }, (_, i) => i + 1),
		);
		for (const r of rows) {
			expect(r.state, `${r.number}`).toBe("waiting");
			expect(r.waiting_for, `${r.number}`).toBeTruthy();
			expect(r.switch_on).toBe(false);
			expect([r.outbox_id, r.call_id, r.task_id]).toEqual([null, null, null]);
		}
		const said = (n: number) => rows.find((r) => r.number === n)?.waiting_for;
		expect(said(3)).toBe("setting.review_wait_minutes");
		expect(said(10)).toBe("an urgent call");
		expect(said(30)).toContain("forwarded");
	});
});

describe("simulate", () => {
	test("refuses a function that is off, and one answered on the call", async () => {
		w = await createWorld();
		expect((await simulateFunction(w.deps, { function_number: 3 })).ok).toBe(
			false,
		);
		expect((await simulateFunction(w.deps, { function_number: 19 })).ok).toBe(
			false,
		);
		expect((await simulateFunction(w.deps, { function_number: 99 })).ok).toBe(
			false,
		);
	});

	test("carries out this function only, and the board then shows its own row", async () => {
		w = await createWorld({
			review_wait_minutes: 60,
			review_link: "https://reviews.example/leave",
		});
		await approved(w, "review_after_completion");
		const contact = await contactWith(w, "service");
		await completedJob(w, contact.id);
		expect((await row(3))?.waiting_for).toBe("its switch (off)");
		await on(w, 3);
		w.advance(2 * 3_600_000);
		await addCall(w, { urgent: true });
		await approved(w, "missed_call");
		const done = await must(simulateFunction(w.deps, { function_number: 3 }));
		expect(done.sent).toBe(1);
		const [sent] = await sentFor(w, "review_after_completion");
		const three = await row(3);
		expect(three?.state).toBe("simulated");
		expect(three?.outbox_id).toBe(sent?.id);
		expect(three?.last?.outcome).toBe("simulated, not sent");
		/* 9 shares the trigger: it is not shown as working on 3's row. */
		const nine = await row(9);
		expect(nine?.state).toBe("waiting");
		expect(nine?.outbox_id).toBeNull();
		expect(nine?.sent_under).toBe(3);
	});

	test("another function's due row is left in the queue", async () => {
		w = await createWorld({
			review_wait_minutes: 60,
			review_link: "https://reviews.example/leave",
		});
		await approved(w, "review_after_completion");
		await approved(w, "announcement_run");
		const contact = await contactWith(w, "service");
		await completedJob(w, contact.id);
		await on(w, 3);
		await on(w, 25);
		w.advance(2 * 3_600_000);
		await must(simulateFunction(w.deps, { function_number: 25 }));
		expect(await outbox(w)).toEqual([]);
	});

	test("a reason the engine gives is the fact the row names", async () => {
		w = await createWorld({
			review_wait_minutes: 60,
			review_link: "https://reviews.example/leave",
		});
		await approved(w, "review_after_completion");
		const contact = await contactWith(w, null);
		await completedJob(w, contact.id);
		await on(w, 3);
		w.advance(2 * 3_600_000);
		await must(simulateFunction(w.deps, { function_number: 3 }));
		const three = await row(3);
		expect(three?.state).toBe("waiting");
		expect(three?.waiting_for).toContain("no_consent");
		expect(three?.last).toMatchObject({
			outcome: "skip",
			reason: "no_consent",
		});
	});
});

describe("inbound functions", () => {
	test("shown as answering only with the call behind them", async () => {
		w = await createWorld();
		const contact = await contactWith(w, "service");
		const call = await addCall(w, { aiDisclosedAt: w.now() });
		const before = await row(17);
		expect(before?.state).toBe("waiting");
		await addVisit(w, contact.id, new Date(w.now().getTime() + DAY), {
			createdByCallId: call,
		});
		expect(await row(17)).toMatchObject({ state: "inbound", call_id: call });
		expect(await row(16)).toMatchObject({ state: "inbound", call_id: call });
		expect((await row(19))?.state).toBe("waiting");
		/* No hours are configured, so nothing is known to be after hours. */
		expect((await row(6))?.waiting_for).toContain("hours.weekly");
	});

	test("14 shows the owner task it raised", async () => {
		w = await createWorld();
		const result = await playScenario(
			{ deps: w.deps, advance: (ms) => w.advance(ms) },
			14,
		);
		expect(result.outcome).toBe("owner_task");
		expect(await row(14)).toMatchObject({
			state: "owner_task",
			task_id: result.outcome === "owner_task" ? result.task_id : "",
		});
	});
});
