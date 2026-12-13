import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	contacts,
	invoices,
	ownerAgentEvents,
} from "../../../src/db/schema.js";
import { reportMoneyText } from "../../../src/domain/pricing/index.js";
import { weeklyBriefTick } from "../../../src/services/owner/weekly_brief_send.js";
import {
	buildWeeklyBrief,
	setWeeklyBrief,
	weeklyBriefSettings,
} from "../../../src/services/reports/weekly_brief.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	START,
	type TestDeps,
} from "../services/support.js";

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps({ ...SCHEDULING_CONFIG });
	deps.clock.set(START);
});
afterEach(async () => {
	await deps.close();
});

const events = () => deps.db.select().from(ownerAgentEvents);

describe("the weekly brief", () => {
	test("is off until the owner picks a day and time; a bad one is refused", async () => {
		expect(await weeklyBriefSettings(deps)).toMatchObject({
			enabled: false,
			weekday: 1,
			at: "08:00",
			next_run_at: null,
		});
		expect(await weeklyBriefTick(deps)).toBeNull();
		expect(
			await setWeeklyBrief(deps, { enabled: true, weekday: 7, at: "08:00" }),
		).toEqual({ ok: false, problem: "bad_day" });
		expect(
			await setWeeklyBrief(deps, { enabled: true, weekday: 1, at: "8am" }),
		).toEqual({ ok: false, problem: "bad_time" });
	});

	test("is sent once at the chosen business time, then set for the next week", async () => {
		const set = await setWeeklyBrief(deps, {
			enabled: true,
			weekday: 1,
			at: "08:00",
		});
		// Monday 10:00 in Toronto now: the next is Monday 2030-01-14 08:00 there (13:00 UTC).
		expect(set.ok && set.settings.next_run_at?.toISOString()).toBe(
			"2030-01-14T13:00:00.000Z",
		);
		deps.clock.set(new Date("2030-01-14T12:59:00.000Z"));
		expect(await weeklyBriefTick(deps)).toBeNull();
		deps.clock.set(new Date("2030-01-14T13:00:30.000Z"));
		const words = await weeklyBriefTick(deps);
		expect(words).toMatch(/^Your week: the week of Mon 7 Jan\./);
		expect(words).toMatch(/Calls: 0 answered, 0 missed\./);
		expect(words).toMatch(/Nothing waits for you\.$/);
		expect(await weeklyBriefTick(deps)).toBeNull();
		const sent = await events();
		expect(sent).toHaveLength(1);
		expect(sent[0]).toMatchObject({ kind: "briefing" });
		expect((await weeklyBriefSettings(deps)).next_run_at?.toISOString()).toBe(
			"2030-01-21T13:00:00.000Z",
		);
	});

	test("weeks missed while nothing ran send one brief, not one per week", async () => {
		await setWeeklyBrief(deps, { enabled: true, weekday: 1, at: "08:00" });
		deps.clock.set(new Date("2030-02-06T12:00:00.000Z"));
		expect(await weeklyBriefTick(deps)).not.toBeNull();
		expect(await weeklyBriefTick(deps)).toBeNull();
		expect(await events()).toHaveLength(1);
		expect((await weeklyBriefSettings(deps)).next_run_at?.toISOString()).toBe(
			"2030-02-11T13:00:00.000Z",
		);
	});

	test("turned off, nothing is sent", async () => {
		await setWeeklyBrief(deps, { enabled: true, weekday: 1, at: "08:00" });
		await setWeeklyBrief(deps, { enabled: false, weekday: 1, at: "08:00" });
		deps.clock.set(new Date("2030-01-14T14:00:00.000Z"));
		expect(await weeklyBriefTick(deps)).toBeNull();
		expect(await events()).toHaveLength(0);
	});

	test("says overdue money through the pricing words and no customer's name", async () => {
		const contact = "00000000-0000-4000-8000-000000000001";
		await deps.db
			.insert(contacts)
			.values({ id: contact, fullName: "Ada Okafor" });
		await deps.db.insert(invoices).values({
			contactId: contact,
			kind: "final",
			state: "issued",
			title: "Kitchen",
			currency: "CAD",
			subtotalMinor: 123_456,
			taxStatus: "unknown",
			totalMinor: 123_456,
			dueOn: "2030-01-01",
			dueAt: new Date("2030-01-02T05:00:00.000Z"),
			issuedAt: new Date("2029-12-20T15:00:00.000Z"),
		});
		const brief = await buildWeeklyBrief(deps);
		expect(brief.words).toContain(
			`Overdue now: 1 invoice, ${reportMoneyText(123_456, "CAD")}.`,
		);
		expect(reportMoneyText(123_456, "CAD")).toBe("CAD 1,234.56");
		expect(reportMoneyText(500, "JPY")).toBe("JPY 500");
		expect(brief.words).not.toContain("Ada");
	});
});
