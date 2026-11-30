// F-01, Task 8: fifty notes in any 24 hours, then one line. A flood of calls must not become a flood
// of texts, must never reach the owner as more than one line, and must not hold an emergency back.
import { afterEach, describe, expect, test } from "vitest";
import type { carrierDeliveries } from "../../../src/db/schema.js";
import type { DeliverySettings } from "../../../src/services/delivery/settings.js";
import {
	CALL_NOTE_DAILY_CAP,
	MORE_CALLS,
	moreKey,
} from "../../../src/services/delivery/source_call_note.js";
import { dryRun } from "../../../src/services/delivery/worker.js";
import {
	ended,
	HOUR,
	MINUTE,
	NOTE,
	NOTES,
	seedRows,
} from "./call_note_support.js";
import { alert, createDelivery, ON, OWNER, rows } from "./support.js";

const DAY = 24 * HOUR;
let d: Awaited<ReturnType<typeof createDelivery>>;
afterEach(() => d?.close());
const open = async (over: Partial<DeliverySettings> = {}) => {
	d = await createDelivery({ ...NOTES, ...over });
	return d;
};
const notes = () => d.sender.sent.filter((m) => m.body !== MORE_CALLS);
const more = () => d.sender.sent.filter((m) => m.body === MORE_CALLS);
const ago = (ms: number) => new Date(d.w.now().getTime() - ms);
/** The ledger's rows the test did not seed. */
const ours = async (ids: readonly string[]) =>
	(await rows(d.w)).filter((r) => ids.includes(r.sourceId));

test("the constants", () => {
	expect(CALL_NOTE_DAILY_CAP).toBe(50);
	expect(MORE_CALLS).toBe("More calls came in. Open the app.");
	expect(moreKey("x")).toBe("call_note_more:x");
});

test.each([
	[0, 1, 0],
	[49, 1, 0],
	[50, 0, 1],
	[51, 0, 1],
])("with %i sent: %i note, %i line", async (n, sent, lines) => {
	await open();
	await seedRows(d.w, n, d.w.now());
	const id = await ended(d.w);
	for (let i = 0; i < 3; i++) await d.pass();
	expect(notes()).toHaveLength(sent);
	expect(more()).toHaveLength(lines);
	const mine = await ours([id]);
	if (lines === 1) {
		expect(
			mine.find((r) => r.idempotencyKey === `call_note:${id}`),
		).toMatchObject({ state: "blocked", errorCode: "call_note_cap" });
		expect(more()[0]).toMatchObject({ channel: "sms", to: OWNER });
		expect(mine.find((r) => r.idempotencyKey === moreKey(id))).toMatchObject({
			source: "call_note",
			recipientKind: "owner",
			channel: "sms",
			state: "sent",
		});
	}
});

test("the fiftieth and the fifty-first of one pass: one note, then the line", async () => {
	await open();
	await seedRows(d.w, 49, d.w.now());
	await ended(d.w, { endedAt: ago(3 * MINUTE) });
	await ended(d.w, { endedAt: ago(2 * MINUTE) });
	await ended(d.w);
	for (let i = 0; i < 3; i++) await d.pass();
	expect(notes()).toHaveLength(1);
	expect(more()).toHaveLength(1);
});

// Catches: the blocked ones waiting for room, and a line for each call or each hour. Calls come in
// all through the day; a pass every half hour for 25 hours.
test("one line for many calls, and the blocked ones never trickle out", async () => {
	await open();
	await seedRows(d.w, 50, d.w.now());
	const ids: string[] = [];
	for (let i = 0; i < 5; i++)
		ids.push(await ended(d.w, { endedAt: ago((i + 2) * MINUTE) }));
	for (let t = 0; t < 50; t++) {
		await d.pass();
		d.w.advance(30 * MINUTE);
	}
	expect(more()).toHaveLength(1);
	expect(notes()).toHaveLength(0);
	const blocked = (await ours(ids)).filter((r) => r.state === "blocked");
	expect(blocked).toHaveLength(5);
	for (const row of blocked) expect(row.errorCode).toBe("call_note_cap");
});

test("calls blocked later the same day bring no second line", async () => {
	await open();
	await seedRows(d.w, 50, d.w.now());
	await ended(d.w);
	await d.pass();
	await d.pass();
	expect(more()).toHaveLength(1);
	d.w.advance(6 * HOUR);
	await ended(d.w);
	await d.pass();
	await d.pass();
	expect(more()).toHaveLength(1);
	expect(notes()).toHaveLength(0);
});

test("a day later, at the cap again, there is one line again", async () => {
	await open();
	await seedRows(d.w, 50, d.w.now());
	await ended(d.w);
	await d.pass();
	await d.pass();
	d.w.advance(DAY + MINUTE);
	await seedRows(d.w, 50, d.w.now());
	await ended(d.w);
	for (let i = 0; i < 3; i++) await d.pass({ since: ago(DAY) });
	expect(more()).toHaveLength(2);
	expect(notes()).toHaveLength(0);
});

test.each([
	["24 h and 1 ms", DAY + 1, 1],
	["24 h less 1 ms", DAY - 1, 0],
])("the window rolls: 50 sent %s ago", async (_, ms, sent) => {
	await open();
	await seedRows(d.w, 50, ago(ms));
	await ended(d.w);
	await d.pass();
	expect(notes()).toHaveLength(sent);
});

// Catches: the window counted from when the row was made, so that fifty retries sent now are old.
test("a row is counted by when it last went, not by when it was made", async () => {
	await open();
	await seedRows(d.w, 50, ago(DAY + HOUR), { updatedAt: d.w.now() });
	await ended(d.w);
	await d.pass();
	expect(notes()).toHaveLength(0);
});

test.each<[(typeof carrierDeliveries.$inferInsert)["state"], number]>([
	["failed", 1],
	["blocked", 1],
	["sending", 0],
	["retry", 0],
	["unknown", 0],
	["undelivered", 0],
	["delivered", 0],
	["sent", 0],
])("fifty rows %s: %i note goes", async (state, sent) => {
	await open();
	await seedRows(d.w, 50, d.w.now(), {
		state,
		...(state === "blocked" ? { errorCode: "simulated", attempts: 0 } : {}),
	});
	await ended(d.w);
	await d.pass();
	expect(notes()).toHaveLength(sent);
});

test("a retry does not count itself", async () => {
	await open();
	await seedRows(d.w, 49, d.w.now());
	await ended(d.w);
	d.sender.answers.push("unavailable");
	await d.pass();
	expect(await d.pass()).toMatchObject({ sent: 0 });
	d.w.advance(MINUTE);
	await d.pass();
	expect(d.sender.sent.map((m) => m.body)).toEqual([NOTE, NOTE]);
});

test("a retry that finds the cap full is blocked, once and for ever", async () => {
	await open();
	const id = await ended(d.w);
	d.sender.answers.push("unavailable");
	await d.pass();
	await seedRows(d.w, 50, d.w.now());
	d.w.advance(MINUTE);
	for (let i = 0; i < 3; i++) await d.pass();
	expect(notes()).toHaveLength(1);
	expect(more()).toHaveLength(1);
	expect(
		(await ours([id])).find((r) => r.idempotencyKey === `call_note:${id}`),
	).toMatchObject({ state: "blocked", errorCode: "call_note_cap" });
});

describe("the line", () => {
	async function atCap(): Promise<string> {
		await open();
		await seedRows(d.w, 50, d.w.now());
		return ended(d.w);
	}

	test("a process that ends after the block still says the line next time, once", async () => {
		await atCap();
		await d.pass();
		const next = await createDelivery(NOTES, d.w);
		await next.pass();
		await next.pass();
		expect([...d.sender.sent, ...next.sender.sent].map((m) => m.body)).toEqual([
			MORE_CALLS,
		]);
	});

	test("blocked by one worker, said by another that remembers nothing", async () => {
		const id = await atCap();
		// The row as a worker killed between the block and the line leaves it.
		await seedRows(d.w, 1, d.w.now(), {
			sourceId: id,
			idempotencyKey: `call_note:${id}`,
			state: "blocked",
			errorCode: "call_note_cap",
			attempts: 0,
		});
		await d.pass();
		await d.pass();
		expect(d.sender.sent.map((m) => m.body)).toEqual([MORE_CALLS]);
		expect(await ours([id])).toHaveLength(2);
	});

	test("three passes at once: one line", async () => {
		await atCap();
		await d.pass({});
		await Promise.all([d.pass(), d.pass(), d.pass()]);
		expect(more()).toHaveLength(1);
	});

	// Catches: the line made from a row that was blocked for another reason.
	test("a call blocked for another reason brings no line", async () => {
		await open();
		await seedRows(d.w, 3, d.w.now(), {
			state: "blocked",
			errorCode: "erased",
			attempts: 0,
		});
		await d.pass();
		await d.pass();
		expect(d.sender.sent).toEqual([]);
	});

	test.each<[string, Partial<DeliverySettings>]>([
		["the switch off", { call_notes: false }],
		["nobody listed", { allow_list: { kind: "nobody" } }],
		["no first person", { alert: { ...ON.alert, first: undefined } }],
		["no floor", { since: undefined }],
		["no text messages", { channels: new Set(["whatsapp", "email"]) }],
	])("%s after the block: no line", async (_, over) => {
		const id = await atCap();
		await seedRows(d.w, 1, d.w.now(), {
			sourceId: id,
			idempotencyKey: `call_note:${id}`,
			state: "blocked",
			errorCode: "call_note_cap",
			attempts: 0,
		});
		await d.pass(over);
		await d.pass(over);
		expect(d.sender.sent).toEqual([]);
	});

	test("with whatsapp alerts the line is a text message too", async () => {
		await atCap();
		const over = { alert: { ...ON.alert, channel: "whatsapp" as const } };
		for (let i = 0; i < 3; i++) await d.pass(over);
		expect(more()).toMatchObject([{ channel: "sms", to: OWNER }]);
	});

	test("a line that could not go is tried again under its own key", async () => {
		const id = await atCap();
		d.sender.answers.push("unavailable");
		await d.pass();
		await d.pass();
		expect(more()).toHaveLength(1);
		d.w.advance(MINUTE);
		await d.pass();
		expect(more()).toHaveLength(2);
		expect(
			(await rows(d.w)).filter((r) =>
				r.idempotencyKey.startsWith("call_note_more:"),
			),
		).toMatchObject([
			{ idempotencyKey: moreKey(id), state: "sent", attempts: 2 },
		]);
	});

	test.each(["rejected", "throw"] as const)(
		"a line that ended %s is not repeated that day",
		async (answer) => {
			await atCap();
			d.sender.answers.push(answer);
			for (let i = 0; i < 5; i++) {
				await d.pass();
				d.w.advance(3 * HOUR);
				await ended(d.w);
			}
			expect(more()).toHaveLength(1);
		},
	);

	// Catches: a line counted in the fifty, or the fifty's own count read with it.
	test("it is not one of the fifty", async () => {
		await open();
		await seedRows(d.w, 49, d.w.now());
		const sourceId = d.w.deps.ids.uuid();
		await seedRows(d.w, 1, d.w.now(), {
			sourceId,
			idempotencyKey: moreKey(sourceId),
		});
		await ended(d.w);
		await d.pass();
		expect(notes().map((m) => m.body)).toEqual([NOTE]);
	});

	test("it names nobody: the same words whoever called", async () => {
		await atCap();
		await d.pass();
		await d.pass();
		expect(d.sender.sent.map((m) => m.body)).toEqual([MORE_CALLS]);
	});
});

describe("whose rows count", () => {
	test("customers' rows and the alerts' never do", async () => {
		await open();
		for (const source of [
			"outbound_message",
			"follow_up",
			"text_reply",
			"owner_alert",
		] as const)
			await seedRows(d.w, 60, d.w.now(), { source });
		await ended(d.w);
		await d.pass();
		expect(notes()).toHaveLength(1);
	});

	// Catches: the cap read for every message to the owner.
	test("a full cap stops no emergency", async () => {
		await open({ owner_alerts: true });
		await seedRows(d.w, 60, d.w.now());
		await ended(d.w);
		await alert(d.w);
		await d.pass();
		expect(d.sender.sent[0]?.body).toMatch(/^Emergency call:/);
		d.w.advance(5 * MINUTE);
		await d.pass();
		expect(
			d.sender.sent.filter((m) => m.body.startsWith("Emergency call")).length,
		).toBeGreaterThanOrEqual(2);
	});

	test("the dry run says the cap would block, and writes nothing", async () => {
		await open();
		await seedRows(d.w, 50, d.w.now());
		const id = await ended(d.w);
		expect(await dryRun(d.deps, d.settings)).toEqual([
			{
				source: "call_note",
				source_id: id,
				would: "block",
				reason: "call_note_cap",
			},
		]);
		expect(await ours([id])).toEqual([]);
	});
});
