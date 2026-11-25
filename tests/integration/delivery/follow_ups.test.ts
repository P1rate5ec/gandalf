import { afterEach, expect, test } from "vitest";
import { STARTER_TEMPLATES } from "../../../src/domain/automations/run/templates.js";
import { dryRun } from "../../../src/services/delivery/worker.js";
import { recordInboundMessage } from "../../../src/services/follow_ups/inbound_messages.js";
import { consoleOptOut } from "../../../src/services/follow_ups/owner_consent.js";
import { setSetting } from "../../../src/services/follow_ups/owner_switches.js";
import {
	approved,
	completedJob,
	HOUR,
	must,
	off,
	on,
	outbox,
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
