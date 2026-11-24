import { afterEach, describe, expect, test } from "vitest";
import { createDueControl } from "../../../src/services/follow_ups/due_control.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { addCall } from "./records.js";
import { CONFIG, contactWith, outbox, type World } from "./support.js";

/* The test drive's clock: advance it, run what is due, see the simulated outbox. */

let deps: TestDeps;
afterEach(async () => {
	await deps?.close();
});

const MINUTE = 60_000;
const world = () =>
	({
		deps,
		advance: (ms: number) => deps.clock.advance(ms),
		now: () => deps.clock.now(),
	}) as World;
const box = () => outbox(world());

describe("the test drive's clock", () => {
	test("nothing goes out until a function is on, its time has come and the engine is run", async () => {
		deps = await createTestDeps(CONFIG);
		const control = createDueControl(deps);
		const contact = await contactWith(world(), "transactional");
		await addCall(world(), {
			fromE164: contact.phone,
			endReason: "caller_hangup",
		});
		expect((await control.run()).sent).toBe(0);
		await control.turn(1, true);
		expect((await control.run()).sent).toBe(0);
		const before = (await control.view()).now.getTime();
		control.advance(10);
		expect((await control.view()).now.getTime() - before).toBe(10 * MINUTE);
		/* The clock alone sends nothing. */
		expect(await box()).toEqual([]);
		expect((await control.run()).sent).toBe(1);
		expect((await control.run()).sent).toBe(0);
		const [sent] = await box();
		expect(sent?.simulated).toBe(true);
		const view = await control.view();
		expect(view.outbox.map((row) => row.id)).toEqual([sent?.id]);
		expect(view.outbox[0]?.body).toBe(sent?.body);
		expect(view.outbox[0]?.to).not.toBe(contact.phone);
		expect(view.functions).toHaveLength(30);
	});

	test("a function turned off says nothing however late it gets", async () => {
		deps = await createTestDeps(CONFIG);
		const control = createDueControl(deps);
		await control.turn(1, true);
		await control.turn(1, false);
		const contact = await contactWith(world(), "transactional");
		await addCall(world(), {
			fromE164: contact.phone,
			endReason: "caller_hangup",
		});
		control.advance(10);
		expect((await control.run()).sent).toBe(0);
		expect(await box()).toEqual([]);
	});

	test("the clock only moves forward, by whole minutes, at most 400 days at once", async () => {
		deps = await createTestDeps(CONFIG);
		const control = createDueControl(deps);
		for (const bad of [0, -5, 1.5, Number.NaN, 400 * 1440 + 1])
			expect(() => control.advance(bad)).toThrow();
	});

	test("tries one function after another on fictional people in one database", async () => {
		deps = await createTestDeps(CONFIG);
		const control = createDueControl(deps);
		for (const number of [3, 2, 13, 14, 2, 16, 19]) await control.try(number);
		const tried = await control.try(2);
		expect(tried.outcome).toBe("simulated");
		expect((await control.try(19)).outcome).toBe("refused");
		const functions = (await control.view()).functions;
		const of = (n: number) => functions.find((f) => f.number === n)?.state;
		expect([of(3), of(2), of(13), of(14), of(16)]).toEqual([
			"simulated",
			"simulated",
			"simulated",
			"owner_task",
			"simulated",
		]);
		for (const row of await box()) expect(row.simulated).toBe(true);
	});
});
