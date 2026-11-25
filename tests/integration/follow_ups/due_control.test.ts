import { afterEach, describe, expect, test } from "vitest";
import { runClockCommand } from "../../../src/cli/clock.js";
import {
	appointments,
	contacts,
	messageConsents,
} from "../../../src/db/schema.js";
import { AUTOMATION_FUNCTIONS } from "../../../src/domain/automations/index.js";
import { createDueControl } from "../../../src/services/follow_ups/due_control.js";
import { readBeats } from "../../../src/services/heartbeats.js";
import { createBookingLinks } from "../../../src/services/website/booking_links.js";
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

	// F-02, Task 7: the test drive runs the clock's loop in this process, over the moved clock.
	const runByItself = (control: ReturnType<typeof createDueControl>) =>
		runClockCommand([], {
			deps,
			pass: control.pass,
			lock: async () => ({
				held: async () => true,
				release: async () => undefined,
			}),
			wait: async () => false,
			stopped: () => false,
			stdout: () => undefined,
			stderr: () => undefined,
		});
	async function missedCall() {
		deps = await createTestDeps(CONFIG);
		const control = createDueControl(deps);
		await control.turn(1, true);
		const contact = await contactWith(world(), "transactional");
		await addCall(world(), {
			fromE164: contact.phone,
			endReason: "caller_hangup",
		});
		return control;
	}

	test.each([
		[true, 1],
		[false, 0],
	])(
		"no button: what the moved clock made due, with the function on = %s",
		async (onNow, messages) => {
			const control = await missedCall();
			if (!onNow) await control.turn(1, false);
			control.advance(10);
			expect(await runByItself(control)).toBe(0);
			expect(await box()).toHaveLength(messages);
			for (const row of await box()) expect(row.simulated).toBe(true);
			/* The heartbeat is in real time, not ten minutes ahead: the pages read it by theirs. */
			expect((await readBeats(deps)).clock).toMatchObject({
				updated_at: deps.clock.now(),
				last_ok_at: deps.clock.now(),
			});
		},
	);

	test("before its time nothing goes, however often the loop passes", async () => {
		const control = await missedCall();
		for (let i = 0; i < 3; i++) expect(await runByItself(control)).toBe(0);
		expect(await box()).toEqual([]);
		control.advance(10);
		for (let i = 0; i < 3; i++) expect(await runByItself(control)).toBe(0);
		expect(await box()).toHaveLength(1);
	});

	/* Catches a pass outside the one-at-a-time queue: the button pressed while the loop passes. */
	test("the loop's pass and the button never interleave", async () => {
		const control = await missedCall();
		control.advance(10);
		const [pass, run] = await Promise.all([control.pass(), control.run()]);
		expect([pass.totals.sent, run.sent]).toEqual([1, 0]);
		expect(await box()).toHaveLength(1);
	});

	test("the loop's pass waits its turn behind what was asked first", async () => {
		const control = await missedCall();
		control.advance(10);
		const [, pass] = await Promise.all([
			control.turn(1, false),
			control.pass(),
		]);
		expect(pass.totals.sent).toBe(0);
		expect(pass.switches_readable).toBe(true);
		expect(await box()).toEqual([]);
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

describe("what the test drive can be shown", () => {
	test("15 with everything on: its own rule, said of its own person, not of an earlier one's cap", async () => {
		deps = await createTestDeps(CONFIG);
		const control = createDueControl(deps);
		for (const f of AUTOMATION_FUNCTIONS) await control.turn(f.number, true);
		/* This person has had the day's one message: the cap is true of them. */
		expect((await control.try(25)).outcome).toBe("simulated");
		expect(await control.try(15)).toEqual({
			outcome: "refused",
			reason: "review_request_within_a_day",
		});
		const [review] = (await box()).filter(
			(row) => row.triggerId === "review_after_completion",
		);
		expect(review?.simulated).toBe(true);
		/* With the review off the same function goes out. */
		for (const number of [3, 9, 20, 28]) await control.turn(number, false);
		expect((await control.try(15)).outcome).toBe("simulated");
	});

	test("a refusal names its time in the business's zone", async () => {
		/* 22:00 in Toronto: quiet hours. */
		deps = await createTestDeps(CONFIG);
		deps.clock.advance(12 * 60 * MINUTE);
		const tried = await createDueControl(deps).try(1);
		expect(tried).toMatchObject({
			outcome: "refused",
			reason: expect.stringMatching(/^queued until .*8:00/),
		});
		expect(JSON.stringify(tried)).not.toMatch(/T\d\d:\d\d/);
	});

	test("26 carries the site's link when the site has an address; without one, plain words", async () => {
		const SITE = { ...CONFIG, website: { address: "https://build.example" } };
		deps = await createTestDeps(SITE);
		const booking_links = createBookingLinks(deps.config, "k".repeat(32));
		const control = createDueControl({ ...deps, booking_links });
		expect((await control.try(1)).outcome).toBe("simulated");
		expect((await control.try(26)).outcome).toBe("simulated");
		expect((await control.try(1)).outcome).toBe("simulated");
		const bodies = (await box()).map((row) => row.body);
		expect(
			bodies.filter((b) => b.includes("https://build.example/b/c1")),
		).toHaveLength(1);
		expect(bodies).toHaveLength(3);
		await deps.close();
		deps = await createTestDeps(CONFIG);
		expect((await createDueControl(deps).try(26)).outcome).toBe("simulated");
		expect((await box())[0]?.body).toContain("Reply here with what you need");
	});

	test("a visit booked on a call: no reminder until a fictional consent, then one, for that visit only", async () => {
		deps = await createTestDeps(CONFIG);
		const control = createDueControl(deps);
		await control.turn(2, true);
		const contact = "00000000-0000-4000-8000-0000000000e1";
		const visit = "00000000-0000-4000-8000-0000000000e2";
		const starts = new Date(deps.clock.now().getTime() + 23 * 60 * MINUTE);
		const ends = new Date(starts.getTime() + 60 * MINUTE);
		await deps.db.insert(contacts).values({
			id: contact,
			fullName: "Dana Fischer",
			phoneE164: "+14165550123",
			phoneOwnership: "stated",
		});
		await deps.db.insert(appointments).values({
			id: visit,
			contactId: contact,
			resourceId: "crew",
			startsAt: starts,
			endsAt: ends,
			createdAt: deps.clock.now(),
		});
		expect((await control.run()).sent).toBe(0);
		expect((await control.view()).visits).toEqual([
			{ id: visit, who: "Dana Fischer", starts_at: starts, consent: "none" },
		]);
		expect(await control.consent("00000000-0000-4000-8000-00000000dead")).toBe(
			false,
		);
		expect(await control.consent(visit)).toBe(true);
		expect((await control.view()).visits[0]?.consent).toBe("recorded");
		const [record] = await deps.db.select().from(messageConsents);
		expect(record).toMatchObject({
			contactId: contact,
			purpose: "service",
			wordingVersion: "test-drive-fictional-1",
			expiresAt: new Date(ends.getTime() + 24 * 60 * MINUTE),
		});
		control.advance(1);
		expect((await control.run()).sent).toBe(1);
		expect((await box())[0]?.triggerId).toBe("reminder_before_visit");
	});
});
