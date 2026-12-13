// Lane pushvoice (D-158): the phone's push token, and the computer's push alerts with a fake sender.
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { ManualClock } from "../../../src/adapters/clock/manual.js";
import { FakePushSender } from "../../../src/adapters/push/fake.js";
import {
	calls,
	ownerAgentPhonePushItems,
	ownerAgentPhonePushMessages,
	ownerAgentPhonePushTokens,
	ownerAgentTasks,
	ownerAlerts,
	tasks,
} from "../../../src/db/schema.js";
import {
	HOURLY_CAP,
	MIN_GAP_MS,
	PushNotifier,
	RECEIPT_AFTER_MS,
	RECEIPT_EVERY_MS,
} from "../../../src/owner/push/notifier.js";
import { ALLOWED_BODIES } from "../../../src/owner/push/signals.js";
import { recordEvent } from "../../../src/services/owner/agent_events.js";
import { draftMessage } from "../../../src/services/owner/crm_acts.js";
import {
	createPairingCode,
	redeemPairingCode,
	revokeDevice,
} from "../../../src/services/owner/phone_pairing.js";
import { TEST_CARD } from "../services/support.js";
import {
	CONTACT,
	type Harness,
	harness,
	KEY,
	random,
	seed,
} from "./support.js";

const TOKEN = "ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]";
const TOKEN_2 = "ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]";

let h: Harness;
let sender: FakePushSender;
let notifier: PushNotifier | undefined;
const clock = () => h.deps.clock as ManualClock;

async function deviceId(): Promise<string> {
	const { body } = await h.get("/me");
	return body.device_id as string;
}

let calls_made = 0;
async function newAlert(): Promise<string> {
	calls_made += 1;
	const [call] = await h.deps.db
		.insert(calls)
		.values({
			direction: "inbound",
			provider: "sim",
			providerCallId: `sim-alert-${calls_made}`,
			fromE164: "+14165550101",
			contactId: CONTACT,
			startedAt: h.deps.clock.now(),
		})
		.returning({ id: calls.id });
	const callId = call?.id as string;
	const [task] = await h.deps.db
		.insert(tasks)
		.values({
			kind: "urgent",
			title: "Burst pipe at Pat Example's, 12 Cedar Lane",
			contactId: CONTACT,
			callId,
			createdAt: h.deps.clock.now(),
		})
		.returning({ id: tasks.id });
	const [alert] = await h.deps.db
		.insert(ownerAlerts)
		.values({
			kind: "emergency",
			callId,
			taskId: task?.id as string,
		})
		.returning({ id: ownerAlerts.id });
	return alert?.id as string;
}

async function reminder(words: string): Promise<void> {
	await recordEvent(h.deps.db, h.deps, { kind: "reminder", speak: words });
}

const later = (ms: number) => clock().advance(ms);

describe("the phone's push token (contract: pushvoice)", () => {
	beforeEach(async () => {
		h = await harness();
		await seed(h.deps);
	});
	afterEach(async () => h.close());

	test("off until the phone registers; a token that is not an Expo token is refused", async () => {
		expect((await h.get("/push")).body).toEqual({
			sending: "off",
			registered: false,
			urgent_only: false,
			platform: null,
			dropped: null,
		});
		for (const body of [
			{ token: "not-a-token", platform: "ios" },
			{ token: TOKEN, platform: "windows" },
			{ token: TOKEN, platform: "ios", extra: 1 },
			{ token: "ExponentPushToken[short]", platform: "ios" },
		])
			expect((await h.post("/push/token", body)).status).toBe(400);
		const on = await h.post("/push/token", { token: TOKEN, platform: "ios" });
		expect(on.status).toBe(200);
		expect(on.body).toMatchObject({
			registered: true,
			sending: "off",
			platform: "ios",
		});
		const rows = await h.deps.db.select().from(ownerAgentPhonePushTokens);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ deviceId: await deviceId(), token: TOKEN });
	});

	test("a new token replaces the old; urgent only; turned off", async () => {
		await h.post("/push/token", { token: TOKEN, platform: "ios" });
		await h.post("/push/token", {
			token: TOKEN_2,
			platform: "ios",
			urgent_only: true,
		});
		const rows = await h.deps.db.select().from(ownerAgentPhonePushTokens);
		expect(rows.map((r) => r.token)).toEqual([TOKEN_2]);
		expect(
			(await h.post("/push/settings", { urgent_only: false })).body.urgent_only,
		).toBe(false);
		expect(
			(await h.post("/push/settings", { urgent_only: "yes" })).status,
		).toBe(400);
		const off = await h.post("/push/off");
		expect(off.body).toMatchObject({
			registered: false,
			dropped: "turned_off",
		});
		expect((await h.post("/push/settings", { urgent_only: true })).status).toBe(
			409,
		);
	});

	test("unpairing drops the token, from the phone and from the computer", async () => {
		await h.post("/push/token", { token: TOKEN, platform: "android" });
		expect((await h.post("/unpair")).status).toBe(200);
		const [row] = await h.deps.db.select().from(ownerAgentPhonePushTokens);
		expect(row).toMatchObject({ droppedReason: "unpaired" });
		expect(row?.droppedAt).not.toBeNull();

		// Pair again (a new device), register the same token: it moves to the new pairing.
		const { code } = await createPairingCode(h.deps, random, KEY);
		const paired = await redeemPairingCode(
			h.deps,
			{ code, device_name: "Phone" },
			random,
			KEY,
		);
		if (!paired.ok) throw new Error("no pairing");
		h.token = paired.value.token;
		await h.post("/push/token", { token: TOKEN, platform: "android" });
		const rows = await h.deps.db.select().from(ownerAgentPhonePushTokens);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			deviceId: paired.value.device_id,
			droppedAt: null,
		});
		const done = await revokeDevice(h.deps, paired.value.device_id);
		expect(done.ok).toBe(true);
		const [after] = await h.deps.db.select().from(ownerAgentPhonePushTokens);
		expect(after?.droppedReason).toBe("unpaired");
	});

	test("a test push is refused while the computer does not send", async () => {
		await h.post("/push/token", { token: TOKEN, platform: "ios" });
		const r = await h.post("/push/test");
		expect(r.status).toBe(503);
		expect(r.body.error).toBe("push_off");
	});
});

describe("the computer's push alerts, with a fake push service", () => {
	beforeEach(async () => {
		sender = new FakePushSender();
		h = await harness({
			push: (sources) => {
				notifier = new PushNotifier({ sources, sender });
				return notifier;
			},
		});
		await seed(h.deps);
	});
	afterEach(async () => h.close());

	const beat = async () => {
		const report = await notifier?.tick();
		if (report === undefined) throw new Error("no notifier");
		return report;
	};

	// Review F-8 (2026-12-13, D-161): shutdown closes the database after the listener step, so stop()
	// waits for a beat under way, and no beat starts after it.
	test("stop waits for a beat under way to finish, and no beat runs after it", async () => {
		if (notifier === undefined) throw new Error("no notifier");
		const n = notifier;
		let release: () => void = () => undefined;
		const held = new Promise<void>((r) => {
			release = r;
		});
		const tick = n.tick.bind(n);
		let ticks = 0;
		n.tick = async () => {
			ticks++;
			await held;
			return tick();
		};
		const running = n.beat();
		let stopped = false;
		const stopping = n.stop().then(() => {
			stopped = true;
		});
		await new Promise((r) => setTimeout(r, 20));
		expect(stopped).toBe(false);
		release();
		await stopping;
		expect(stopped).toBe(true);
		expect(await running).toBeDefined();
		expect(await n.beat()).toBeUndefined();
		expect(ticks).toBe(1);
	});

	test("what was open when alerts were turned on is not pushed; a new alert is, once, urgent", async () => {
		await newAlert();
		await h.post("/push/token", { token: TOKEN, platform: "ios" });
		expect((await h.get("/push")).body.sending).toBe("on");
		await beat();
		expect(sender.sent).toHaveLength(0);

		const id = await newAlert();
		later(1_000);
		expect(await beat()).toMatchObject({ sent: 1 });
		expect(sender.sent).toHaveLength(1);
		expect(sender.sent[0]).toMatchObject({
			to: TOKEN,
			title: "Gandalf: urgent",
			body: "An urgent call needs you.",
			urgent: true,
			link: { tab: "alerts", id },
			badge: 2,
		});
		later(60 * 60_000);
		await beat();
		expect(sender.sent).toHaveLength(1);
	});

	test("no customer data and no money in what is pushed", async () => {
		await h.post("/push/token", { token: TOKEN, platform: "ios" });
		await beat();
		await newAlert();
		const drafted = await draftMessage(h.deps, {
			contact_id: CONTACT,
			channel: "sms",
			body: `Pat, the deposit is $2,500.01. Card ${TEST_CARD}`,
			idempotency_key: "k-push",
		});
		expect(drafted.ok).toBe(true);
		await reminder(
			"Call Pat Example at +14165550101 about the $2,500.01 deposit",
		);
		later(1_000);
		await beat();
		expect(sender.sent).toHaveLength(1);
		const all = JSON.stringify(sender.sent);
		for (const secret of [
			"Pat",
			"Example",
			"+1416",
			"4165550101",
			"Cedar",
			"2,500",
			"2500",
			"deposit",
			TEST_CARD,
		])
			expect(all).not.toContain(secret);
		for (const m of sender.sent) {
			expect(ALLOWED_BODIES.some((re) => re.test(m.body))).toBe(true);
			expect(["Gandalf", "Gandalf: urgent"]).toContain(m.title);
		}
		expect(sender.sent[0]?.body).toBe("Urgent: 3 things need you.");
		// Several things: no link, so a tap opens Today.
		expect(sender.sent[0]?.link).toBeUndefined();
	});

	test("rate limit: normal pushes wait for the gap and go as one; an urgent one does not wait", async () => {
		await h.post("/push/token", { token: TOKEN, platform: "ios" });
		await beat();
		await reminder("one");
		later(1_000);
		await beat();
		expect(sender.sent.map((m) => m.body)).toEqual(["You have a reminder."]);
		await reminder("two");
		await reminder("three");
		later(1_000);
		expect(await beat()).toMatchObject({ sent: 0, held: 1 });
		const id = await newAlert();
		later(1_000);
		await beat();
		// The urgent one goes now, carrying the two waiting reminders with it.
		expect(sender.sent.at(-1)).toMatchObject({
			urgent: true,
			body: "Urgent: 3 things need you.",
		});
		expect(sender.sent.at(-1)?.link).toBeUndefined();
		later(MIN_GAP_MS);
		await beat();
		expect(sender.sent).toHaveLength(2);
		expect(id).toBeTruthy();
	});

	test(`at most ${HOURLY_CAP} pushes an hour to one phone`, async () => {
		await h.post("/push/token", { token: TOKEN, platform: "ios" });
		await beat();
		for (let i = 0; i < HOURLY_CAP + 3; i += 1) {
			await reminder(`r${i}`);
			later(MIN_GAP_MS);
			await beat();
		}
		const sentInHour = sender.sent.length;
		expect(sentInHour).toBeLessThanOrEqual(HOURLY_CAP);
		later(60 * 60_000);
		await beat();
		expect(sender.sent.length).toBe(sentInHour + 1);
	});

	test("an urgent-only phone hears only urgent things", async () => {
		await h.post("/push/token", {
			token: TOKEN,
			platform: "ios",
			urgent_only: true,
		});
		await beat();
		await reminder("quiet");
		later(MIN_GAP_MS);
		await beat();
		expect(sender.sent).toHaveLength(0);
		await newAlert();
		later(1_000);
		await beat();
		expect(sender.sent).toHaveLength(1);
		expect(sender.sent[0]?.urgent).toBe(true);
	});

	test("a finished answer asked from the phone opens that answer; one asked elsewhere is not pushed", async () => {
		await h.post("/push/token", { token: TOKEN, platform: "ios" });
		await beat();
		const now = h.deps.clock.now();
		const ids = [
			"00000000-0000-4000-8000-00000000aa01",
			"00000000-0000-4000-8000-00000000aa02",
		];
		for (const [n, source] of [
			["0", "owner_phone"],
			["1", "assistant_page"],
		] as const)
			await h.deps.db.insert(ownerAgentTasks).values({
				id: ids[Number(n)] as string,
				conversationId: ids[Number(n)] as string,
				source,
				request: "Who owes me money?",
				state: "done",
				runnerId: "test",
				heartbeatAt: now,
				finalText: "Pat Example owes CAD 2,500.01.",
				createdAt: now,
				finishedAt: now,
			});
		for (const id of ids)
			await recordEvent(h.deps.db, h.deps, {
				task_id: id,
				kind: "task_finished",
				speak: "Done.",
			});
		later(1_000);
		await beat();
		expect(sender.sent).toHaveLength(1);
		expect(sender.sent[0]).toMatchObject({
			body: "Your answer is ready.",
			link: { tab: "answer", id: ids[0] },
		});
	});

	test("receipts: delivered, and a dead token is dropped; a token dead at sending is dropped at once", async () => {
		await h.post("/push/token", { token: TOKEN, platform: "ios" });
		await beat();
		await newAlert();
		later(1_000);
		await beat();
		const [message] = await h.deps.db
			.select()
			.from(ownerAgentPhonePushMessages);
		expect(message).toMatchObject({
			state: "accepted",
			ticketId: "ticket-1",
			urgent: true,
			items: 1,
		});
		// Too early: not asked.
		expect(await notifier?.checkReceipts(true)).toBe(0);
		expect(sender.asked).toHaveLength(0);
		later(RECEIPT_AFTER_MS);
		sender.receiptsById.set("ticket-1", { ok: true });
		expect(await notifier?.checkReceipts(true)).toBe(1);
		const [delivered] = await h.deps.db
			.select()
			.from(ownerAgentPhonePushMessages);
		expect(delivered?.state).toBe("delivered");

		await newAlert();
		later(60_000);
		await beat();
		later(RECEIPT_AFTER_MS + RECEIPT_EVERY_MS);
		sender.receiptsById.set("ticket-2", {
			ok: false,
			dead: true,
			error: "DeviceNotRegistered",
		});
		await notifier?.checkReceipts(true);
		expect((await h.get("/push")).body).toMatchObject({
			registered: false,
			dropped: "device_not_registered",
		});
		const failed = await h.deps.db
			.select()
			.from(ownerAgentPhonePushMessages)
			.where(eq(ownerAgentPhonePushMessages.ticketId, "ticket-2"));
		expect(failed[0]).toMatchObject({
			state: "failed",
			error: "DeviceNotRegistered",
		});

		// Registers again with a new token; dead at once this time.
		sender.deadAtSend.add(TOKEN_2);
		await h.post("/push/token", { token: TOKEN_2, platform: "ios" });
		await newAlert();
		later(60_000);
		expect(await beat()).toMatchObject({ dropped: 1 });
		expect((await h.get("/push")).body.dropped).toBe("device_not_registered");
		const before = sender.sent.length;
		await newAlert();
		later(60_000);
		await beat();
		expect(sender.sent.length).toBe(before);
	});

	test("a dead receipt for an old token does not drop the phone's newer token", async () => {
		await h.post("/push/token", { token: TOKEN, platform: "ios" });
		await beat();
		await newAlert();
		later(1_000);
		await beat();
		later(1_000);
		await h.post("/push/token", { token: TOKEN_2, platform: "ios" });
		later(RECEIPT_AFTER_MS);
		sender.receiptsById.set("ticket-1", {
			ok: false,
			dead: true,
			error: "DeviceNotRegistered",
		});
		await notifier?.checkReceipts(true);
		expect((await h.get("/push")).body.registered).toBe(true);
	});

	test("the push service down: nothing is marked told, and it is tried again after a pause", async () => {
		await h.post("/push/token", { token: TOKEN, platform: "ios" });
		await beat();
		await newAlert();
		const { PushUnavailable } = await import(
			"../../../src/adapters/push/port.js"
		);
		sender.down = new PushUnavailable("http_503", true);
		later(1_000);
		expect(await beat()).toMatchObject({ skipped: "unavailable" });
		const device = await deviceId();
		const told = await h.deps.db
			.select()
			.from(ownerAgentPhonePushItems)
			.where(and(eq(ownerAgentPhonePushItems.deviceId, device)));
		expect(told.every((row) => row.messageId === null)).toBe(true);
		sender.down = undefined;
		expect(await beat()).toMatchObject({ skipped: "backoff" });
		later(30_000);
		expect(await beat()).toMatchObject({ sent: 1 });
		expect(sender.sent).toHaveLength(1);
	});

	test("an unpaired phone is never sent anything", async () => {
		await h.post("/push/token", { token: TOKEN, platform: "ios" });
		await beat();
		await h.post("/unpair");
		await newAlert();
		later(1_000);
		await beat();
		expect(sender.sent).toHaveLength(0);
	});

	test("a test push, at most once a minute", async () => {
		expect((await h.post("/push/test")).status).toBe(409);
		await h.post("/push/token", { token: TOKEN, platform: "android" });
		const first = await h.post("/push/test");
		expect(first).toEqual({ status: 200, body: { sent: true } });
		expect(sender.sent[0]).toMatchObject({
			body: "Test from Gandalf. Alerts reach this phone.",
			urgent: false,
		});
		expect((await h.post("/push/test")).status).toBe(429);
		later(61_000);
		expect((await h.post("/push/test")).status).toBe(200);
	});
});
