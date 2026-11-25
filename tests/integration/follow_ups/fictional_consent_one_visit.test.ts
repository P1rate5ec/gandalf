// N-9 (re-check of 2026-11-25): the test drive's made-up consent is for the visit its page names.
// It lets no message about another visit go, and no other follow-up. Simulated only.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	appointments,
	contacts,
	messageConsents,
} from "../../../src/db/schema.js";
import {
	createDueControl,
	type DueControl,
} from "../../../src/services/follow_ups/due_control.js";
import { recordConsent } from "../../../src/services/follow_ups/owner_consent.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import {
	CONFIG,
	completedJob,
	DAY,
	HOUR,
	MINUTE,
	must,
	outbox,
	queue,
	START,
	type World,
} from "./support.js";

const DANA = "00000000-0000-4000-8000-0000000000d1";
const FIRST = "00000000-0000-4000-8000-0000000000d2";
const SECOND = "00000000-0000-4000-8000-0000000000d3";

let deps: TestDeps;
let control: DueControl;
beforeEach(async () => {
	deps = await createTestDeps(CONFIG);
	control = createDueControl(deps);
	await deps.db.insert(contacts).values({
		id: DANA,
		fullName: "Dana Fischer",
		phoneE164: "+14165550123",
		phoneOwnership: "stated",
	});
});
afterEach(() => deps.close());

const world = () => ({ deps }) as World;
const visit = (id: string, in_ms: number) =>
	deps.db.insert(appointments).values({
		id,
		contactId: DANA,
		resourceId: "crew",
		startsAt: new Date(START.getTime() + in_ms),
		endsAt: new Date(START.getTime() + in_ms + HOUR),
		createdAt: START,
	});
const consents = async () =>
	(await control.view()).visits.map((v) => [v.id, v.consent]);
const realConsent = () =>
	must(
		recordConsent(deps, {
			contact_id: DANA,
			channel: "sms",
			purpose: "service",
			status: "given",
			source: "in_person",
			wording_version: "v1",
		}),
	);
/** What each simulated message was about: its trigger and its subject. */
const sent = async () => {
	const rows = await queue(world());
	return (await outbox(world())).map((row) => {
		const of = rows.find((q) => q.id === row.queueId);
		return [row.triggerId, of?.sourceId];
	});
};

test("two visits of one person: a press on one leaves the other without a consent on the page", async () => {
	await visit(FIRST, 24 * HOUR);
	await visit(SECOND, 29 * HOUR);
	expect(await control.consent(FIRST)).toBe(true);
	expect(await consents()).toEqual([
		[FIRST, "recorded"],
		[SECOND, "none"],
	]);
	expect(await control.consent(SECOND)).toBe(true);
	expect(await consents()).toEqual([
		[FIRST, "recorded"],
		[SECOND, "recorded"],
	]);
});

describe("the reminders of two visits of one person", () => {
	/* Tuesday 09:00 and Wednesday 11:00: a reminder each, a day before, more than a day apart. */
	const bothReminders = async () => {
		await control.turn(2, true);
		control.advance(1);
		await control.run();
		const early = (await sent()).length;
		control.advance((25 * HOUR) / MINUTE);
		await control.run();
		return [early, (await sent()).length - early];
	};
	beforeEach(async () => {
		await visit(FIRST, 23 * HOUR);
		await visit(SECOND, 49 * HOUR);
	});

	test("a press on the first lets its reminder go and not the second visit's", async () => {
		await control.consent(FIRST);
		expect(await bothReminders()).toEqual([1, 0]);
		expect(await sent()).toEqual([["reminder_before_visit", FIRST]]);
	});

	test("a press on the second lets its reminder go and not the first visit's", async () => {
		await control.consent(SECOND);
		expect(await bothReminders()).toEqual([0, 1]);
		expect(await sent()).toEqual([["reminder_before_visit", SECOND]]);
	});

	test("control: a press on each lets both reminders go", async () => {
		await control.consent(FIRST);
		await control.consent(SECOND);
		expect(await bothReminders()).toEqual([1, 1]);
	});

	test("control: a real consent covers both, as it always did", async () => {
		await realConsent();
		expect(await consents()).toEqual([
			[FIRST, "recorded"],
			[SECOND, "recorded"],
		]);
		control.advance(1);
		expect(await bothReminders()).toEqual([1, 1]);
	});

	test("a real consent that is taken back leaves the pressed visit's alone", async () => {
		await control.consent(FIRST);
		await realConsent();
		await deps.db
			.update(messageConsents)
			.set({ revokedAt: START })
			.where(eq(messageConsents.wordingVersion, "v1"));
		expect(await consents()).toEqual([
			[FIRST, "recorded"],
			[SECOND, "none"],
		]);
	});
});

describe("any other follow-up to the same person", () => {
	const review = async () => {
		await control.turn(3, true);
		await completedJob(world(), DANA);
		control.advance((DAY + MINUTE) / MINUTE);
		await control.run();
		return (await sent()).map(([trigger]) => trigger);
	};
	beforeEach(() => visit(FIRST, 30 * HOUR));

	test("a review request does not go on the visit's consent", async () => {
		await control.consent(FIRST);
		expect(await review()).toEqual([]);
	});

	test("control: it goes on a real one", async () => {
		await realConsent();
		control.advance(1);
		expect(await review()).toEqual(["review_after_completion"]);
	});

	test("the visit's reminder still goes when the review may not", async () => {
		await control.consent(FIRST);
		await control.turn(2, true);
		expect(await review()).toEqual(["reminder_before_visit"]);
	});
});
