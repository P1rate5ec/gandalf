import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { callTurns, followUpQueue, tasks } from "../../../src/db/schema.js";
import { recordInboundMessage } from "../../../src/services/follow_ups/inbound_messages.js";
import { setSetting } from "../../../src/services/follow_ups/owner_switches.js";
import {
	approveShownFollowUp,
	listWaitingFollowUps,
} from "../../../src/services/follow_ups/waiting.js";
import {
	saveTextBackWords,
	setTextBack,
	textBackView,
} from "../../../src/services/owner/text_back.js";
import { addCall } from "../follow_ups/records.js";
import {
	approved,
	contactWith,
	createWorld,
	HOUR,
	MINUTE,
	must,
	on,
	outbox,
	queue,
	type World,
} from "../follow_ups/support.js";

/*
 * D-165: missed-call text-back. It waits for the owner's yes to each text unless he chose
 * automatic; quiet hours, STOP and the one-a-day cap hold either way; a call where the caller never
 * spoke is texted even when code made it a "recovered call" callback task.
 */

let w: World;
afterEach(async () => {
	await w?.close();
});

async function world(settings: Record<string, unknown> = {}) {
	w = await createWorld({ missed_call_wait_minutes: 5, ...settings });
	await approved(w, "missed_call");
	await on(w, 1);
}

describe("missed-call text-back", () => {
	test("by default each text waits for the owner's yes; approved, it goes once", async () => {
		await world();
		const contact = await contactWith(w, "transactional");
		await addCall(w, { fromE164: contact.phone, endReason: "caller_hangup" });
		w.advance(6 * MINUTE);
		await w.run();
		expect(await outbox(w)).toEqual([]);
		const [waiting] = await listWaitingFollowUps(w.deps);
		expect(waiting).toMatchObject({
			trigger_id: "missed_call",
			can_approve: true,
			carries_money: false,
		});
		expect(waiting?.body).toContain("sorry we missed your call");
		expect((await textBackView(w.deps)).waiting).toBe(1);
		await must(
			approveShownFollowUp(w.deps, {
				queue_id: String(waiting?.queue_id),
				payload_sha256: String(waiting?.shown_sha256),
			}),
		);
		await w.run();
		await w.run();
		expect(await outbox(w)).toHaveLength(1);
	});

	test("new words after the ask: the old yes no longer fits and nothing goes on it", async () => {
		await world();
		const contact = await contactWith(w, "transactional");
		await addCall(w, { fromE164: contact.phone, endReason: "caller_hangup" });
		w.advance(6 * MINUTE);
		await w.run();
		const [waiting] = await listWaitingFollowUps(w.deps);
		await must(
			saveTextBackWords(
				w.deps,
				"{{business_name}}: we missed your call and will ring you back. Reply STOP to opt out.",
			),
		);
		const answer = await approveShownFollowUp(w.deps, {
			queue_id: String(waiting?.queue_id),
			payload_sha256: String(waiting?.payload_sha256),
		});
		expect(answer.ok).toBe(false);
		await w.run();
		expect(await outbox(w)).toEqual([]);
	});

	test("automatic: it goes by itself, but never in quiet hours", async () => {
		await world({ missed_call_text_back_sending: "automatic" });
		const contact = await contactWith(w, "transactional");
		// 10:00 Toronto start; move to 22:00, inside quiet hours (21:00 to 08:00).
		w.advance(12 * HOUR);
		await addCall(w, { fromE164: contact.phone, endReason: "caller_hangup" });
		w.advance(6 * MINUTE);
		await w.run();
		expect(await outbox(w)).toEqual([]);
		const held = await queue(w);
		expect(held.map((r) => r.state)).toEqual(["queued"]);
		w.advance(10 * HOUR + 30 * MINUTE);
		await w.run();
		await w.run();
		expect(await outbox(w)).toHaveLength(1);
	});

	test("a number that said STOP gets no text-back", async () => {
		await world({ missed_call_text_back_sending: "automatic" });
		const contact = await contactWith(w, "transactional");
		await recordInboundMessage(w.deps, {
			channel: "sms",
			provider: "sim",
			provider_message_id: "stop-1",
			from: contact.phone,
			body: "STOP",
		});
		w.advance(MINUTE);
		await addCall(w, { fromE164: contact.phone, endReason: "caller_hangup" });
		w.advance(6 * MINUTE);
		await w.run();
		await w.run();
		const sent = await outbox(w);
		expect(sent.filter((m) => m.triggerId === "missed_call")).toEqual([]);
	});

	test("hung up before speaking: texted even with code's recovered-call task; spoke and left a task: not", async () => {
		await world({ missed_call_text_back_sending: "automatic" });
		const silent = await contactWith(w, "transactional");
		const talker = await contactWith(w, "transactional");
		const quiet = await addCall(w, {
			fromE164: silent.phone,
			endReason: "provider_failure",
		});
		await w.deps.db.insert(tasks).values({
			kind: "callback",
			title: "Callback (recovered call)",
			callId: quiet,
		});
		const spoke = await addCall(w, {
			fromE164: talker.phone,
			endReason: "caller_hangup",
		});
		await w.deps.db.insert(callTurns).values({
			callId: spoke,
			seq: 1,
			role: "caller",
			kind: "speech",
			text: "I need my gutters cleaned",
		});
		await w.deps.db.insert(tasks).values({
			kind: "callback",
			title: "Callback (recovered call)",
			callId: spoke,
		});
		w.advance(6 * MINUTE);
		await w.run();
		await w.run();
		const sent = await outbox(w);
		expect(sent.map((m) => m.toAddress)).toEqual([silent.phone]);
	});

	test("the owner's settings: off by default, words checked, way of sending kept", async () => {
		w = await createWorld();
		const view = await textBackView(w.deps);
		expect(view).toMatchObject({
			on: false,
			sending: "owner_approves_each",
			words: null,
		});
		expect(view.blockers.map((b) => b.code)).toEqual([
			"switch_off",
			"no_words",
			"wait_not_set",
		]);
		const bad = await saveTextBackWords(w.deps, "We missed you! 20% off!");
		expect(bad.ok).toBe(false);
		expect(bad.ok ? [] : bad.error.code).toBe("bad_words");
		const good = await saveTextBackWords(
			w.deps,
			"{{business_name}}: sorry we missed you. Reply STOP to opt out.",
		);
		expect(good.ok && good.value.words?.version).toBe(1);
		const set = await setTextBack(w.deps, { on: true, sending: "automatic" });
		expect(set).toMatchObject({ on: true, sending: "automatic" });
		// An unreadable value falls back to asking each time.
		await setSetting(w.deps, {
			key: "missed_call_text_back_sending",
			value: null,
		});
		expect((await textBackView(w.deps)).sending).toBe("owner_approves_each");
		const rows = await w.deps.db
			.select()
			.from(followUpQueue)
			.where(eq(followUpQueue.triggerId, "missed_call"));
		expect(rows).toEqual([]);
	});
});
