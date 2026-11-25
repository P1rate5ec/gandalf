// M-5 (security review of lane rest, 2026-11-25): the test drive's made-up consent is nobody's
// yes. The delivery worker really sends, so it never goes by one, whatever its settings; the
// engine's local outbox (simulated) still may, for the visit the press was about.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { appointments, contacts } from "../../../src/db/schema.js";
import type { DeliverySettings } from "../../../src/services/delivery/settings.js";
import { dryRun } from "../../../src/services/delivery/worker.js";
import {
	createDueControl,
	type DueControl,
} from "../../../src/services/follow_ups/due_control.js";
import {
	recordConsent,
	revokeConsent,
} from "../../../src/services/follow_ups/owner_consent.js";
import { HOUR, outbox } from "../follow_ups/support.js";
import {
	approve,
	createDelivery,
	must,
	queued,
	rows,
	START,
} from "./support.js";

const DANA = "00000000-0000-4000-8000-0000000000d1";
const VISIT = "00000000-0000-4000-8000-0000000000d2";
const PHONE = "+14165550123";

let d: Awaited<ReturnType<typeof createDelivery>>;
let control: DueControl;
beforeEach(async () => {
	d = await createDelivery();
	control = createDueControl(d.deps);
});
afterEach(() => d.close());

/** A caller's own record (not a seeded one) with a visit booked on the call, 23 hours away. */
async function dana() {
	await d.deps.db.insert(contacts).values({
		id: DANA,
		fullName: "Dana Fischer",
		phoneE164: PHONE,
		phoneOwnership: "stated",
	});
	await d.deps.db.insert(appointments).values({
		id: VISIT,
		contactId: DANA,
		resourceId: "crew",
		startsAt: new Date(START.getTime() + 23 * HOUR),
		endsAt: new Date(START.getTime() + 24 * HOUR),
		createdAt: START,
	});
	await control.turn(2, true);
}
const real = () =>
	must(
		recordConsent(d.deps, {
			contact_id: DANA,
			channel: "sms",
			purpose: "service",
			status: "given",
			source: "in_person",
			wording_version: "v1",
		}),
	);
/** The engine's run: one reminder of the visit in its local outbox. */
async function reminded() {
	d.w.advance(60_000);
	expect((await control.run()).sent).toBe(1);
	expect((await outbox(d.w)).map((row) => row.triggerId)).toEqual([
		"reminder_before_visit",
	]);
}
async function nothingGoes(over: Partial<DeliverySettings> = {}) {
	const settings = { ...d.settings, ...over };
	const would = (await dryRun(d.deps, settings)).map((row) => row.would);
	expect(would).not.toContain("send");
	for (let i = 0; i < 3; i++) {
		expect(await d.pass(over)).toMatchObject({ sent: 0 });
		d.w.advance(60_000);
	}
	expect(d.sender.sent).toEqual([]);
	for (const row of await rows(d.w))
		expect(["sent", "sending", "unknown"]).not.toContain(row.state);
}

describe("a reminder made on the made-up consent", () => {
	test.each<[string, Partial<DeliverySettings>]>([
		["everything on, everyone allowed", {}],
		[
			"only follow-ups on, this number on the list",
			{
				outbound_messages: false,
				owner_alerts: false,
				text_replies: false,
				call_notes: false,
				allow_list: { kind: "only", addresses: [PHONE] },
			},
		],
		[
			"no caps to speak of, any age",
			{
				daily_cap: 10_000,
				daily_cap_per_recipient: 100,
				max_age_ms: 400 * 24 * HOUR,
				since: new Date(0),
			},
		],
	])("is not sent: %s", async (_name, over) => {
		await dana();
		expect(await control.consent(VISIT)).toBe(true);
		await reminded();
		await nothingGoes(over);
	});

	test("a real consent taken back since leaves the made-up one, which still sends nothing", async () => {
		await dana();
		const { consent_id } = await real();
		d.w.advance(1000);
		await reminded();
		expect(await control.consent(VISIT)).toBe(true);
		await must(revokeConsent(d.deps, { consent_id }));
		await nothingGoes();
	});
});

describe("control: a real consent sends", () => {
	const goes = async () => {
		expect(await dryRun(d.deps, d.settings)).toMatchObject([
			{ source: "follow_up", would: "send" },
		]);
		expect(await d.pass()).toMatchObject({ sent: 1 });
		expect(d.sender.sent).toMatchObject([{ channel: "sms", to: PHONE }]);
	};
	test("alone", async () => {
		await dana();
		await real();
		await reminded();
		await goes();
	});
	test("with a made-up one beside it, recorded before", async () => {
		await dana();
		await control.consent(VISIT);
		d.w.advance(1000);
		await real();
		await reminded();
		await goes();
	});
	test("with a made-up one beside it, recorded after", async () => {
		await dana();
		await real();
		d.w.advance(1000);
		await control.consent(VISIT);
		await reminded();
		await goes();
	});
});

test("a message of a call, declined on it: the made-up consent is no yes to it", async () => {
	await dana();
	await control.consent(VISIT);
	const id = await queued(
		d.w,
		{ id: DANA, phone: PHONE },
		{ consent: "declined" },
	);
	await approve(d.w, id);
	await nothingGoes();
});
