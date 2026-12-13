import { afterEach, describe, expect, test } from "vitest";
import { serviceDeps } from "../../../src/cli/service_deps.js";
import { auditEvents, followUpOutbox } from "../../../src/db/schema.js";
import { STARTER_TEMPLATES } from "../../../src/domain/automations/run/templates.js";
import { dryRun, runPass } from "../../../src/services/delivery/worker.js";
import { recordInboundMessage } from "../../../src/services/follow_ups/inbound_messages.js";
import { consoleOptOut } from "../../../src/services/follow_ups/owner_consent.js";
import { setSetting } from "../../../src/services/follow_ups/owner_switches.js";
import { runFollowUps } from "../../../src/services/follow_ups/run.js";
import { addCall } from "../follow_ups/records.js";
import {
	approved,
	CONFIG,
	completedJob,
	createWorld,
	DAY,
	HOUR,
	MINUTE,
	must,
	off,
	on,
	outbox,
	queue,
} from "../follow_ups/support.js";
import { contactWith, createDelivery, rows } from "./support.js";

let d: Awaited<ReturnType<typeof createDelivery>>;
afterEach(async () => {
	await d?.close();
});
/** One review request in the engine's local outbox, made at noon. */
async function made() {
	d = await createDelivery();
	await must(setSetting(d.deps, { key: "review_wait_minutes", value: 60 }));
	await must(
		setSetting(d.deps, {
			key: "review_link",
			value: "https://reviews.example/leave",
		}),
	);
	await approved(d.w, "review_after_completion");
	const contact = await contactWith(d.w);
	await completedJob(d.w, contact.id);
	d.w.advance(2 * HOUR);
	await on(d.w, 3);
	await d.w.run();
	const [row] = await outbox(d.w);
	if (row === undefined) throw new Error("nothing in the outbox");
	return { contact, row };
}

test("what the engine put in its outbox really goes, once, in its words, when the engine still says so", async () => {
	const { contact, row } = await made();
	expect(await dryRun(d.deps, d.settings)).toMatchObject([
		{ source: "follow_up", would: "send" },
	]);
	expect(await d.pass()).toMatchObject({ sent: 1 });
	expect(d.sender.sent).toMatchObject([
		{ channel: "sms", to: contact.phone, body: row.body },
	]);
	await d.pass();
	expect(d.sender.sent.length).toBe(1);
});
test("its own switch off: nothing", async () => {
	await made();
	expect((await d.pass({ follow_ups: false })).held).toEqual({ switch_off: 1 });
	expect(d.sender.sent).toEqual([]);
});
test("the owner's function switched off since: not sent", async () => {
	await made();
	await off(d.w, 3);
	expect((await d.pass()).sent).toBe(0);
	expect(d.sender.sent).toEqual([]);
});
test("a STOP since, or the owner's opt-out: not sent", async () => {
	const { contact } = await made();
	await recordInboundMessage(d.deps, {
		channel: "sms",
		provider: "twilio",
		provider_message_id: "SM1",
		from: contact.phone,
		body: "stop",
	});
	expect((await d.pass()).sent).toBe(0);
	expect(await rows(d.w)).toMatchObject([{ state: "blocked" }]);
	await d.close();
	const again = await made();
	await must(
		consoleOptOut(d.deps, { contact_id: again.contact.id, channel: "sms" }),
	);
	expect((await d.pass()).sent).toBe(0);
	expect(d.sender.sent).toEqual([]);
});
test("new wording approved since: not sent in the old words", async () => {
	await made();
	await approved(
		d.w,
		"review_after_completion",
		STARTER_TEMPLATES.review_after_completion.replace(
			"{{business_name}}",
			"Hello from {{business_name}}",
		),
	);
	expect((await d.pass()).blocked).toEqual({ changed_since_queued: 1 });
	expect(d.sender.sent).toEqual([]);
});
test("quiet hours at the moment of delivery hold it", async () => {
	await made();
	d.w.advance(11 * HOUR);
	const report = await d.pass();
	expect(report.sent).toBe(0);
	expect(Object.keys(report.held)).toEqual(["quiet_hours"]);
});

// H2 (review of 2026-11-24): the words hold the website's link, so the sender needs its key too.
test("a message with a booking link goes from a process that has the key; without it, it waits", async () => {
	const w = await createWorld(
		{
			missed_call_wait_minutes: 5,
			missed_call_text_back_sending: "automatic",
		},
		{ ...CONFIG, website: { address: "https://build.example" } },
	);
	d = await createDelivery({}, w);
	const withKey = (secret: string | undefined) => ({
		...w.deps,
		booking_links: serviceDeps(w.deps.db, w.deps.config, secret).booking_links,
	});
	const key = "k".repeat(32);
	await approved(
		w,
		"missed_call",
		"{{business_name}}: sorry we missed you. Choose a time: {{booking_link}} Reply STOP to opt out.",
	);
	await on(w, 26);
	const person = await contactWith(w, "transactional");
	await addCall(w, { fromE164: person.phone, endReason: "caller_hangup" });
	w.advance(6 * MINUTE);
	await runFollowUps(withKey(key), { now: w.now() });
	expect((await outbox(w))[0]?.body).toContain("https://build.example/b/c1");
	const pass = (secret: string | undefined) =>
		runPass(withKey(secret), d.settings, { sender: d.sender });
	expect(await pass(undefined)).toMatchObject({
		sent: 0,
		held: { link_key_missing: 1 },
	});
	expect(await pass(key)).toMatchObject({ sent: 1 });
	expect(d.sender.sent).toHaveLength(1);
});

/*
 * Fix round 1, F2 (FL-105). "Nothing made before DELIVERY_SINCE is ever sent" (settings.ts), and an
 * outbox row is dated when the row is carried out: by a clock that starts late, unattended. The
 * row's own birth decides, whatever date its outbox row carries. Closed while Q-63 is open.
 */
describe("a row queued before DELIVERY_SINCE", () => {
	/** Function 3 on; a job each for as many people; queued now, nothing carried out. */
	async function ready() {
		d = await createDelivery();
		await must(setSetting(d.deps, { key: "review_wait_minutes", value: 60 }));
		await must(
			setSetting(d.deps, {
				key: "review_link",
				value: "https://reviews.example/leave",
			}),
		);
		await approved(d.w, "review_after_completion");
		await on(d.w, 3);
	}
	async function queueOne() {
		const contact = await contactWith(d.w);
		await completedJob(d.w, contact.id);
		d.w.advance(2 * HOUR);
		await runFollowUps(d.deps, { now: d.w.now(), max_claims: 0 });
		return contact;
	}
	const queuedAt = async () =>
		(await queue(d.w)).map((row) => row.createdAt.getTime());
	const all = () => d.deps.db.select().from(auditEvents);

	// Catches: the date of the outbox row alone (as built); the date the work was due.
	test("carried out after it by a late clock: in the outbox, never a candidate; a newer row goes", async () => {
		await ready();
		const early = await queueOne();
		d.w.advance(6 * DAY);
		const since = new Date(d.w.now().getTime() - HOUR);
		const late = await queueOne();
		d = { ...d, settings: { ...d.settings, since } };
		await d.w.run();
		// Still carried out: both are in the outbox, dated now.
		expect((await outbox(d.w)).map((row) => row.contactId).sort()).toEqual(
			[early.id, late.id].sort(),
		);
		for (const row of await outbox(d.w))
			expect(row.deliveredAt).toEqual(d.w.now());
		expect(await dryRun(d.deps, d.settings)).toMatchObject([
			{ source: "follow_up", would: "send" },
		]);
		const report = await d.pass({ since });
		expect(report).toMatchObject({ sent: 1, held: {}, blocked: {} });
		expect(d.sender.sent.map((m) => m.to)).toEqual([late.phone]);
		// No record calls it sent: no delivery row, no delivery audit, and the engine's own words
		// for it say simulated.
		expect(await rows(d.w)).toMatchObject([
			{ contactId: late.id, state: "sent" },
		]);
		const [held] = (await queue(d.w)).filter(
			(row) => row.contactId === early.id,
		);
		const [box] = (await outbox(d.w)).filter(
			(row) => row.contactId === early.id,
		);
		const audits = await all();
		expect(
			audits.filter((a) => JSON.stringify(a).includes(box?.id ?? "-")),
		).toEqual([]);
		const own = audits.filter((a) => a.entityId === held?.id);
		expect(own.map((a) => a.action)).toEqual([
			"follow_up_queued",
			"follow_up_sent_simulated",
		]);
		expect(own[1]?.data).toMatchObject({ simulated: true });
		// Nor on a later pass.
		d.w.advance(15_000);
		expect((await d.pass({ since })).sent).toBe(0);
		expect(d.sender.sent).toHaveLength(1);
	});

	// Catches: a fix that reads another date of the outbox row, or only the newer of the two.
	test.each([
		["the same as it was queued", 0],
		["an hour after DELIVERY_SINCE", 3 * HOUR],
		["tomorrow", DAY],
	])("the outbox row's date says %s: not a candidate", async (_name, ms) => {
		await ready();
		await queueOne();
		const [born = 0] = await queuedAt();
		const since = new Date(born + 2 * HOUR);
		d.w.advance(4 * HOUR);
		await d.w.run();
		await d.deps.db
			.update(followUpOutbox)
			.set({ deliveredAt: new Date(born + ms) });
		expect(await outbox(d.w)).toHaveLength(1);
		const settings = { ...d.settings, since };
		expect(await dryRun(d.deps, settings)).toEqual([]);
		expect(await d.pass({ since })).toMatchObject({ sent: 0 });
		expect(d.sender.sent).toEqual([]);
		expect(await rows(d.w)).toEqual([]);
	});

	// The edge, both ways. Catches: `>` for `>=`, and a date compared by day.
	test.each([
		["a millisecond before it", 1, 0],
		["at that very moment", 0, 1],
	])("queued %s", async (_name, after, sent) => {
		await ready();
		await queueOne();
		const [born = 0] = await queuedAt();
		await d.w.run();
		const since = new Date(born + after);
		d.w.advance(MINUTE);
		await d.deps.db.update(followUpOutbox).set({ deliveredAt: d.w.now() });
		expect((await d.pass({ since })).sent).toBe(sent);
	});

	// Catches: the row's birth held against the moving floor (`floorOf`), so that a row put off by
	// quiet hours, or waiting for the owner's yes, ages out unsent.
	test("queued after it and held overnight: it still goes", async () => {
		await ready();
		const since = new Date(d.w.now().getTime() - MINUTE);
		await queueOne();
		const [born = 0] = await queuedAt();
		d.w.advance(20 * HOUR);
		await d.w.run();
		expect(d.w.now().getTime() - born).toBeGreaterThan(12 * HOUR);
		expect(await d.pass({ since, max_age_ms: 2 * HOUR })).toMatchObject({
			sent: 1,
		});
	});

	// Fail closed as before. Catches: a join that forgets the date on the settings.
	test("no DELIVERY_SINCE: nothing", async () => {
		await ready();
		await queueOne();
		await d.w.run();
		expect(await d.pass({ since: undefined })).toMatchObject({ sent: 0 });
		expect((await d.pass()).sent).toBe(1);
	});
});
