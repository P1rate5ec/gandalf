import { afterEach, expect, test } from "vitest";
import { serviceDeps } from "../../../src/cli/service_deps.js";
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
	HOUR,
	MINUTE,
	must,
	off,
	on,
	outbox,
} from "../follow_ups/support.js";
import {
	contactWith,
	createDelivery,
	rows,
} from "./support.js";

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
		{ missed_call_wait_minutes: 5 },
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
