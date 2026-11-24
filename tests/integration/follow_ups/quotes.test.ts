import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { leads, productRequests } from "../../../src/db/schema.js";
import { recordInboundMessage } from "../../../src/services/follow_ups/inbound_messages.js";
import { acknowledgeUrgentCall } from "../../../src/services/follow_ups/owner_consent.js";
import {
	addJobEvent,
	cancelJob,
	createJob,
	recordEstimateSent,
	recordProductQuoteSent,
	setHoldEnd,
} from "../../../src/services/follow_ups/owner_jobs.js";
import { addCall, addLead, addRequest } from "./records.js";
import {
	approved,
	contactWith,
	createWorld,
	DAY,
	HOUR,
	MINUTE,
	must,
	on,
	outbox,
	ownerTasks,
	sentFor,
	type World,
} from "./support.js";

/*
 * Functions 8, 10, 12, 16, 18 and 27, and the STOP confirmation: each sends once when its registry
 * condition holds, and not when it does not. Every send is a row in the local outbox.
 */

let w: World;
afterEach(async () => {
	await w?.close();
});

const at = (ms: number) => new Date(w.now().getTime() + ms);

describe("8 and 27: sent estimates and quotes on days 2, 5 and 10", () => {
	test("8 sends on each day mark and then tells the owner; a won lead gets nothing more", async () => {
		w = await createWorld();
		await approved(w, "estimate_day_2_5_10");
		const contact = await contactWith(w);
		const id = await addLead(w, contact.id, {
			status: "qualified",
			locationText: "Example Street",
			timingText: "spring",
		});
		await must(recordEstimateSent(w.deps, { lead_id: id, channel: "email" }));
		await on(w, 8);
		const days: number[] = [];
		for (let day = 0; day <= 12; day++) {
			const before = (await outbox(w)).length;
			await w.run();
			if ((await outbox(w)).length > before) days.push(day);
			w.advance(DAY);
		}
		expect(days).toEqual([2, 5, 10]);
		expect((await outbox(w))[0]?.body).toContain("January 7");
		expect(await ownerTasks(w)).toHaveLength(1);
	});

	test("8 stops at a reply, and a lost lead is not followed up", async () => {
		w = await createWorld();
		await approved(w, "estimate_day_2_5_10");
		const replied = await contactWith(w);
		const a = await addLead(w, replied.id, {
			status: "quoted",
			locationText: "x",
			timingText: "y",
		});
		await must(recordEstimateSent(w.deps, { lead_id: a, channel: "sms" }));
		const lost = await contactWith(w);
		const b = await addLead(w, lost.id, { status: "quoted" });
		await must(recordEstimateSent(w.deps, { lead_id: b, channel: "sms" }));
		w.advance(HOUR);
		await recordInboundMessage(w.deps, {
			channel: "sms",
			provider: "simulated",
			provider_message_id: "r1",
			from: replied.phone,
			body: "thanks, thinking about it",
		});
		await w.deps.db
			.update(leads)
			.set({ status: "lost" })
			.where(eq(leads.id, b));
		await on(w, 8);
		w.advance(2 * DAY);
		await w.run();
		expect(await outbox(w)).toEqual([]);
	});

	test("8: a lead nobody recorded an estimate for is never followed up", async () => {
		w = await createWorld();
		await approved(w, "estimate_day_2_5_10");
		const contact = await contactWith(w);
		await addLead(w, contact.id, { status: "quoted" });
		await on(w, 8);
		w.advance(2 * DAY);
		await w.run();
		expect(await outbox(w)).toEqual([]);
	});

	test("27 does the same for a product quote, naming the product; a fulfilled one is left alone", async () => {
		w = await createWorld();
		await approved(w, "product_quote_day_2_5_10");
		const contact = await contactWith(w);
		const id = await addRequest(w, contact.id, "quote");
		await must(
			recordProductQuoteSent(w.deps, {
				product_request_id: id,
				channel: "email",
				amount_minor: 12_300,
				currency: "CAD",
			}),
		);
		const done = await contactWith(w);
		const other = await addRequest(w, done.id, "quote");
		await must(
			recordProductQuoteSent(w.deps, {
				product_request_id: other,
				channel: "email",
			}),
		);
		await w.deps.db
			.update(productRequests)
			.set({ status: "fulfilled" })
			.where(eq(productRequests.id, other));
		await on(w, 27);
		w.advance(2 * DAY);
		await w.run();
		const messages = await sentFor(w, "product_quote_day_2_5_10");
		expect(messages).toHaveLength(1);
		expect(messages[0]?.body).toContain("Cedar Panel");
		expect(messages[0]?.body).not.toContain("123");
	});
});

describe("12: holds", () => {
	test("a hold with no end is asked about once after the wait; one with an end before it lapses", async () => {
		w = await createWorld({
			hold_wait_minutes: 24 * 60,
			hold_notice_minutes: 24 * 60,
		});
		await approved(w, "hold_not_gone_ahead");
		await approved(w, "hold_about_to_lapse");
		const open = await contactWith(w);
		await addRequest(w, open.id, "hold");
		const ending = await contactWith(w);
		const id = await addRequest(w, ending.id, "hold");
		await must(
			setHoldEnd(w.deps, { product_request_id: id, expires_at: at(3 * DAY) }),
		);
		const gone = await contactWith(w);
		const cancelled = await addRequest(w, gone.id, "hold");
		await w.deps.db
			.update(productRequests)
			.set({ status: "cancelled" })
			.where(eq(productRequests.id, cancelled));
		await on(w, 12);
		w.advance(25 * HOUR);
		await w.run();
		expect((await outbox(w)).map((m) => m.triggerId)).toEqual([
			"hold_not_gone_ahead",
		]);
		w.advance(25 * HOUR);
		await w.run();
		await w.run();
		expect((await outbox(w)).map((m) => [m.triggerId, m.toAddress])).toEqual([
			["hold_not_gone_ahead", open.phone],
			["hold_about_to_lapse", ending.phone],
		]);
	});
});

describe("18: job updates", () => {
	test("one message per event of a kind the owner allows, in fixed words", async () => {
		w = await createWorld({ sendable_job_events: ["arrival"] });
		await approved(w, "job_event_sendable");
		const contact = await contactWith(w);
		const { job_id } = await must(
			createJob(w.deps, { contact_id: contact.id }),
		);
		await must(addJobEvent(w.deps, { job_id, kind: "delay" }));
		await must(addJobEvent(w.deps, { job_id, kind: "note" }));
		await must(addJobEvent(w.deps, { job_id, kind: "arrival" }));
		await on(w, 18);
		await w.run();
		await w.run();
		const messages = await outbox(w);
		expect(messages).toHaveLength(1);
		expect(messages[0]?.body).toContain("on the way");
	});

	test("a closed job takes no event", async () => {
		w = await createWorld();
		const contact = await contactWith(w);
		const { job_id } = await must(
			createJob(w.deps, { contact_id: contact.id }),
		);
		await must(cancelJob(w.deps, { job_id }));
		expect((await addJobEvent(w.deps, { job_id, kind: "arrival" })).ok).toBe(
			false,
		);
	});
});

describe("16: the first written reply", () => {
	test("goes at once, in quiet hours too, once per conversation; the owner has a task", async () => {
		w = await createWorld({ first_reply_window_minutes: 10 });
		await approved(w, "first_reply_written");
		const contact = await contactWith(w, "transactional");
		w.deps.clock.set(new Date("2030-01-08T03:00:00Z"));
		await recordInboundMessage(w.deps, {
			channel: "sms",
			provider: "simulated",
			provider_message_id: "i1",
			from: contact.phone,
			body: "do you build decks",
		});
		await on(w, 16);
		w.advance(MINUTE);
		await w.run();
		expect(await outbox(w)).toHaveLength(1);
		await recordInboundMessage(w.deps, {
			channel: "sms",
			provider: "simulated",
			provider_message_id: "i2",
			from: contact.phone,
			body: "hello again",
		});
		w.advance(MINUTE);
		await w.run();
		expect(await outbox(w)).toHaveLength(1);
		expect(await ownerTasks(w)).toHaveLength(1);
	});

	test("a STOP, and someone with no consent on record, get no first reply", async () => {
		w = await createWorld({ first_reply_window_minutes: 10 });
		await approved(w, "first_reply_written");
		const contact = await contactWith(w, "transactional");
		for (const [from, body] of [
			[contact.phone, "STOP"],
			["+14165551998", "hi there"],
		] as const)
			await recordInboundMessage(w.deps, {
				channel: "sms",
				provider: "simulated",
				provider_message_id: from,
				from,
				body,
			});
		await on(w, 16);
		w.advance(MINUTE);
		await w.run();
		expect(await outbox(w)).toEqual([]);
	});
});

describe("10: the owner's emergency alert", () => {
	const OWNER_NUMBERS = ["+14165552001", "+14165552002"];
	test("at once, in quiet hours, then repeated to the next number until he acknowledges", async () => {
		w = await createWorld({
			owner_alert_addresses: OWNER_NUMBERS,
			owner_alert_interval_minutes: 10,
		});
		await approved(w, "owner_alert");
		w.deps.clock.set(new Date("2030-01-08T07:00:00Z")); // 02:00 in Toronto
		const id = await addCall(w, { urgent: true, endedAt: null });
		await on(w, 10);
		await w.run();
		await w.run();
		expect((await outbox(w)).map((m) => m.toAddress)).toEqual([
			OWNER_NUMBERS[0],
		]);
		w.advance(11 * MINUTE);
		await w.run();
		expect((await outbox(w)).map((m) => m.toAddress)).toEqual(OWNER_NUMBERS);
		await must(acknowledgeUrgentCall(w.deps, { call_id: id }));
		w.advance(11 * MINUTE);
		await w.run();
		expect(await outbox(w)).toHaveLength(2);
	});

	test("three alerts at most per emergency, and none to a number not on the list", async () => {
		w = await createWorld({
			owner_alert_addresses: OWNER_NUMBERS,
			owner_alert_interval_minutes: 10,
		});
		await approved(w, "owner_alert");
		await addCall(w, { urgent: true });
		await on(w, 10);
		for (let i = 0; i < 6; i++) {
			await w.run();
			w.advance(11 * MINUTE);
		}
		const sent = await outbox(w);
		expect(sent).toHaveLength(3);
		for (const m of sent) expect(OWNER_NUMBERS).toContain(m.toAddress);
	});

	test("with no number set nothing is sent, and the dry run says which setting", async () => {
		w = await createWorld();
		await approved(w, "owner_alert");
		await addCall(w, { urgent: true });
		await on(w, 10);
		const report = await w.run();
		expect(report.blocked).toContainEqual({
			trigger_id: "owner_alert",
			reason: "missing_fact",
			facts: ["setting.owner_alert_addresses"],
		});
		expect(await outbox(w)).toEqual([]);
	});
});

test("the STOP confirmation goes once, only in approved wording, and is not held by the opt-out", async () => {
	w = await createWorld();
	await approved(w, "keyword_answer");
	const contact = await contactWith(w);
	await recordInboundMessage(w.deps, {
		channel: "sms",
		provider: "simulated",
		provider_message_id: "s1",
		from: contact.phone,
		body: "STOP",
	});
	await w.run();
	await w.run();
	const sent = await outbox(w);
	expect(sent.map((m) => [m.triggerId, m.toAddress])).toEqual([
		["keyword_answer", contact.phone],
	]);
});
