// F-01, Task 7: the text after a call. To the owner's first number and nobody else, by text message
// and nothing else, for a real phone call only, once, a minute or more after it ended. The sender is
// a fake on this machine.
import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import {
	appointments,
	auditEvents,
	calls,
	carrierDeliveries,
	type DeliverySource,
	pendingActions,
} from "../../../src/db/schema.js";
import { begin } from "../../../src/services/delivery/ledger.js";
import type { DeliverySettings } from "../../../src/services/delivery/settings.js";
import {
	CALL_NOTE_PROVIDERS,
	CALL_NOTE_WAIT_MS,
	callNoteCandidates,
	callNoteKey,
} from "../../../src/services/delivery/source_call_note.js";
import {
	candidates,
	dryRun,
	loader,
	runPass,
} from "../../../src/services/delivery/worker.js";
import {
	confirmedOn,
	ended,
	HOUR,
	LINE,
	MINUTE,
	NAME,
	NOTE,
	NOTES,
} from "./call_note_support.js";
import {
	alert,
	approve,
	contactWith,
	createDelivery,
	ON,
	OWNER,
	queued,
	rows,
	SECOND,
} from "./support.js";

let d: Awaited<ReturnType<typeof createDelivery>>;
afterEach(() => d?.close());
const open = async (over: Partial<DeliverySettings> = {}) => {
	d = await createDelivery({ ...NOTES, ...over });
	return d;
};
const ago = (ms: number) => new Date(d.w.now().getTime() - ms);

test("the constants", () => {
	expect([...CALL_NOTE_PROVIDERS]).toEqual(["twilio"]);
	expect(CALL_NOTE_WAIT_MS).toBe(60_000);
	expect(callNoteKey("x")).toBe("call_note:x");
});

describe("one ended call", () => {
	test("one text, to the first person", async () => {
		await open();
		const id = await ended(d.w);
		await d.pass();
		await d.pass();
		d.w.advance(HOUR);
		await d.pass();
		expect(d.sender.sent).toHaveLength(1);
		expect(d.sender.sent[0]).toMatchObject({
			channel: "sms",
			to: OWNER,
			body: NOTE,
		});
		expect(d.sender.sent[0]).not.toHaveProperty("subject");
		expect(await rows(d.w)).toMatchObject([
			{
				source: "call_note",
				sourceId: id,
				idempotencyKey: `call_note:${id}`,
				recipientKind: "owner",
				channel: "sms",
				toAddress: OWNER,
				state: "sent",
				attempts: 1,
			},
		]);
	});

	test("three passes at once: one text", async () => {
		await open();
		await ended(d.w);
		await Promise.all([d.pass(), d.pass(), d.pass()]);
		expect(d.sender.sent).toHaveLength(1);
	});

	test("two calls: two texts, the older first, each with its own words", async () => {
		await open();
		const b = await ended(
			d.w,
			{ endedAt: ago(2 * MINUTE) },
			{
				full_name: "Second Caller",
			},
		);
		const a = await ended(d.w, { endedAt: ago(3 * MINUTE) });
		await d.pass();
		expect((await rows(d.w)).map((r) => r.sourceId).sort()).toEqual(
			[a, b].sort(),
		);
		expect(d.sender.sent.map((m) => m.body.slice(0, 11))).toEqual([
			NAME,
			"Second Call",
		]);
		expect(d.sender.sent[1]?.body).not.toContain(NAME);
	});

	test.each([
		[59_999, 0],
		[60_000, 1],
		[0, 0],
		[-HOUR, 0],
	])("%i ms after the end: %i", async (ms, sent) => {
		await open();
		await ended(d.w, { endedAt: ago(ms) });
		await d.pass();
		expect(d.sender.sent).toHaveLength(sent);
		expect(await rows(d.w)).toHaveLength(sent);
	});

	test("it waits its minute and goes then", async () => {
		await open();
		await ended(d.w, { endedAt: ago(59_999) });
		await d.pass();
		expect(d.sender.sent).toHaveLength(0);
		d.w.advance(1);
		await d.pass();
		expect(d.sender.sent).toHaveLength(1);
	});

	// Catches: a name or number of the contact's in the body.
	test("the contact's record is in no note", async () => {
		await open();
		const contact = await contactWith(d.w, null);
		await ended(d.w, { contactId: contact.id }, { full_name: NAME });
		await d.pass();
		expect(d.sender.sent[0]?.body).toContain(`${NAME} (confirmed`);
		expect(d.sender.sent[0]?.body).not.toContain(contact.phone.slice(-4));
		// So that an erasure finds a waiting retry.
		expect(await rows(d.w)).toMatchObject([{ contactId: contact.id }]);
	});
});

describe("nobody but the owner", () => {
	test.each<[string, Partial<DeliverySettings>]>([
		["off", { call_notes: false }],
		["nobody listed", { allow_list: { kind: "nobody" } }],
		[
			"only the second listed",
			{ allow_list: { kind: "only", addresses: [SECOND] } },
		],
		[
			"only the caller listed",
			{ allow_list: { kind: "only", addresses: [LINE, "+14165550107"] } },
		],
		["no since", { since: undefined }],
		["no first", { alert: { ...ON.alert, first: undefined } }],
		["no text messages set up", { channels: new Set(["whatsapp", "email"]) }],
	])("%s: nothing is sent", async (_, over) => {
		await open(over);
		await ended(d.w);
		await d.pass({ ...over });
		d.w.advance(MINUTE);
		await d.pass({ ...over });
		expect(d.sender.sent).toEqual([]);
		for (const row of await rows(d.w)) expect(row.state).not.toBe("sent");
	});

	// Catches: the switch that is off "by default" because another is on.
	test("with every other switch on and this one off, no note", async () => {
		d = await createDelivery({ call_notes: false });
		await ended(d.w);
		await d.pass();
		expect(d.sender.sent).toEqual([]);
		expect(await rows(d.w)).toEqual([]);
	});

	test("every message of a pass is to the first person", async () => {
		await open();
		for (let i = 0; i < 4; i++) {
			const c = await contactWith(d.w, null);
			await ended(d.w, { contactId: c.id, fromE164: c.phone });
		}
		await d.pass();
		expect(d.sender.sent).toHaveLength(4);
		for (const m of d.sender.sent)
			expect([m.channel, m.to]).toEqual(["sms", OWNER]);
	});

	// Q4.
	test("whatsapp alerts: the note is still a text message", async () => {
		const whatsapp = { alert: { ...ON.alert, channel: "whatsapp" as const } };
		await open(whatsapp);
		await ended(d.w);
		await d.pass();
		expect(d.sender.sent).toMatchObject([{ channel: "sms", to: OWNER }]);
		await d.close();
		await open({ ...whatsapp, channels: new Set(["whatsapp"]) });
		await ended(d.w);
		await d.pass();
		expect(d.sender.sent).toEqual([]);
	});
});

describe("only a real phone call", () => {
	test.each([
		"sim",
		"chat",
		"testphone",
		"web_form",
		"web_booking",
		"web_visit",
		"text_web_chat",
		"text_sms",
		"simulator",
		"Twilio",
		"twilio ",
		"something_new",
		"",
	])("provider %j never texts", async (provider) => {
		await open();
		// Catches: a list of what not to text, which a new provider is not on.
		await ended(d.w, { provider, isSimulated: false, isSeeded: false });
		await d.pass();
		d.w.advance(HOUR);
		await d.pass();
		expect(d.sender.sent).toEqual([]);
		expect(await rows(d.w)).toEqual([]);
	});

	test.each([
		{ isSimulated: true },
		{ isSeeded: true },
		{ isSimulated: true, isSeeded: true },
		{ endedAt: null },
	])("%j never texts", async (over) => {
		await open();
		await ended(d.w, over);
		await d.pass();
		expect(d.sender.sent).toEqual([]);
		expect(await rows(d.w)).toEqual([]);
	});

	// Catches: the simulated rule read when candidates are listed only.
	test("a call marked simulated while a retry waits is not sent", async () => {
		await open();
		const id = await ended(d.w);
		d.sender.answers.push("unavailable");
		await d.pass();
		expect(d.sender.sent).toHaveLength(1);
		await d.deps.db
			.update(calls)
			.set({ isSimulated: true })
			.where(eq(calls.id, id));
		d.w.advance(HOUR);
		await d.pass();
		expect(d.sender.sent).toHaveLength(1);
		expect((await rows(d.w))[0]?.state).not.toBe("sent");
	});

	test("a call whose provider changed while a retry waits is not sent", async () => {
		await open();
		const id = await ended(d.w);
		d.sender.answers.push("unavailable");
		await d.pass();
		await d.deps.db
			.update(calls)
			.set({ provider: "testphone" })
			.where(eq(calls.id, id));
		d.w.advance(HOUR);
		await d.pass();
		expect(d.sender.sent).toHaveLength(1);
	});
});

// Security review S-3: the candidates' list leaves such a call out, so only a candidate handed in
// whole reaches the load-time check. Catches: that check dropped (it survived every other test).
test.each(["testphone", "Twilio", "something_new"])(
	"S-3: a retry whose call's provider became %j is not sent at load time, even as a candidate",
	async (provider) => {
		await open();
		const id = await ended(d.w);
		d.sender.answers.push("unavailable");
		await d.pass();
		expect(await rows(d.w)).toMatchObject([{ state: "retry" }]);
		await d.deps.db.update(calls).set({ provider }).where(eq(calls.id, id));
		d.w.advance(HOUR);
		const started = await begin(
			d.deps,
			{
				source: "call_note",
				source_id: id,
				key: callNoteKey(id),
				recipient_kind: "owner",
			},
			loader(d.settings),
		);
		expect(started.kind).toBe("refused");
		expect(d.sender.sent).toHaveLength(1);
		expect((await rows(d.w))[0]?.state).not.toMatch(/^(sent|sending)$/);
	},
);

describe("nothing old (Review Focus 5)", () => {
	test.each([
		["started before DELIVERY_SINCE, ended after it", 1, 0],
		["started at DELIVERY_SINCE exactly", 0, 1],
	])("%s", async (_, early, sent) => {
		await open({ since: undefined });
		const since = ago(10 * MINUTE);
		await ended(d.w, { startedAt: new Date(since.getTime() - early) });
		await d.pass({ since });
		expect(d.sender.sent).toHaveLength(sent);
	});

	test("an import of an old call: older than the age limit, never", async () => {
		await open({ since: new Date("2029-01-01T00:00:00Z") });
		await ended(d.w, {
			startedAt: ago(24 * HOUR + 5 * MINUTE),
			endedAt: ago(24 * HOUR + 1),
		});
		// Started long ago and "ended" now, as a spool import closes it.
		await ended(d.w, {
			startedAt: ago(49 * HOUR),
			endedAt: ago(61_000),
		});
		await d.pass();
		expect(d.sender.sent).toEqual([]);
		expect(await rows(d.w)).toEqual([]);
	});

	test("a switch turned on later does not send yesterday's", async () => {
		await open();
		await ended(d.w);
		await d.pass({ call_notes: false });
		await d.pass({ since: d.w.now() });
		expect(d.sender.sent).toEqual([]);
	});

	test("a retry that has grown too old is not sent", async () => {
		await open();
		await ended(d.w);
		d.sender.answers.push("unavailable");
		await d.pass();
		d.w.advance(25 * HOUR);
		await d.pass();
		expect(d.sender.sent).toHaveLength(1);
	});
});

describe("once", () => {
	test("a retry keeps its key and is judged again", async () => {
		await open();
		await ended(d.w);
		d.sender.answers.push("unavailable");
		await d.pass();
		d.w.advance(59_999);
		await d.pass();
		expect(d.sender.sent).toHaveLength(1);
		d.w.advance(1);
		await d.pass();
		expect(d.sender.sent).toHaveLength(2);
		expect(d.sender.sent[0]?.idempotency_key).toBe(
			d.sender.sent[1]?.idempotency_key,
		);
		expect(await rows(d.w)).toMatchObject([{ state: "sent", attempts: 2 }]);
	});

	test.each<[string, Partial<DeliverySettings>]>([
		["the switch turned off", { call_notes: false }],
		["taken off the list", { allow_list: { kind: "nobody" } }],
		["no first person any more", { alert: { ...ON.alert, first: undefined } }],
	])("a retry is judged again: %s", async (_, over) => {
		await open();
		await ended(d.w);
		d.sender.answers.push("unavailable");
		await d.pass();
		d.w.advance(MINUTE);
		await d.pass(over);
		expect(d.sender.sent).toHaveLength(1);
	});

	// The owner changed his number: the waiting note goes to the number he has now.
	test("a retry goes to the first person as it is then, with the note as it is then", async () => {
		await open();
		const id = await ended(d.w);
		d.sender.answers.push("unavailable");
		await d.pass();
		await confirmedOn(d.w, id, { full_name: "Marla Lopez" });
		d.w.advance(MINUTE);
		const first = "+14165550113";
		await d.pass({ alert: { ...ON.alert, first } });
		expect(d.sender.sent.map((m) => m.to)).toEqual([OWNER, first]);
		expect(d.sender.sent[1]?.body).not.toBe(d.sender.sent[0]?.body);
		expect(d.sender.sent[1]?.body).toContain("Marla Lopez");
	});

	test("a killed send is never sent again", async () => {
		await open();
		await ended(d.w);
		d.sender.answers.push("throw");
		expect(await d.pass()).toMatchObject({ errors: 1, sent: 0 });
		for (let i = 0; i < 4; i++) {
			d.w.advance(3 * MINUTE);
			await d.pass();
		}
		expect(d.sender.sent).toHaveLength(1);
		expect(await rows(d.w)).toMatchObject([{ state: "unknown" }]);
	});

	test("a refused number is not tried again", async () => {
		await open();
		await ended(d.w);
		d.sender.answers.push("rejected");
		await d.pass();
		d.w.advance(HOUR);
		await d.pass();
		expect(d.sender.sent).toHaveLength(1);
		expect(await rows(d.w)).toMatchObject([{ state: "failed" }]);
	});

	test("a clock set back sends nothing twice", async () => {
		await open();
		await ended(d.w);
		await d.pass();
		d.w.advance(-30 * MINUTE);
		await d.pass();
		d.w.advance(60 * MINUTE);
		await d.pass();
		expect(d.sender.sent).toHaveLength(1);
	});
});

describe("what it says", () => {
	// Review Focus 1, all the way to the phone.
	test("the name's link never reaches the phone", async () => {
		await open();
		for (const full_name of [
			"Maria https://evil.example/x",
			"Maria‮ evil.example",
			"www.evil.example",
			"Maria ｅｖｉｌ．ｅｘａｍｐｌｅ",
		])
			await ended(d.w, { fromE164: null }, { full_name });
		await d.pass();
		expect(d.sender.sent).toHaveLength(4);
		for (const m of d.sender.sent) {
			expect(m.body).not.toMatch(/https?:|\.example|evil|‮|ｅ/);
			expect(m.body).not.toMatch(/[\p{Cc}\p{Cf}]/u);
		}
	});

	test("a card said as a number and its extension never reaches the phone", async () => {
		await open();
		await ended(
			d.w,
			{ fromE164: null },
			{
				full_name: NAME,
				phone_e164: "+14242424242 ext 424242",
			},
		);
		await d.pass();
		expect(d.sender.sent[0]?.body).not.toMatch(/\d{3}/);
		expect(d.sender.sent[0]?.body).toContain("is not shown");
	});

	// Security review S-1, the shape the receptionist's tool writes: the number alone in
	// `phone_e164`, with its extension in `phone_raw`.
	test("S-1: a card in phone_raw's extension, with phone_e164 the number alone, never reaches the phone", async () => {
		await open();
		await ended(
			d.w,
			{ fromE164: null },
			{
				full_name: NAME,
				phone_e164: "+14242424242",
				phone_raw: "+14242424242 ext 424242",
			},
		);
		await d.pass();
		expect(d.sender.sent).toHaveLength(1);
		expect(d.sender.sent[0]?.body).not.toMatch(/\d{3}/);
		expect(d.sender.sent[0]?.body).toContain("is not shown");
	});

	// Security review S-8, Bobby's ruling (via the CTO, 2026-11-29): PAGE ONLY. A proposal the caller
	// never agreed to is left out of the text the owner gets.
	test.each(["expired", "superseded"] as const)(
		"S-8: a proposal left %s: its name and number are not in the text",
		async (status) => {
			await open();
			const id = await ended(d.w);
			await d.deps.db
				.update(pendingActions)
				.set({ status, result: null })
				.where(eq(pendingActions.callId, id));
			await d.pass();
			expect(d.sender.sent).toHaveLength(1);
			const body = d.sender.sent[0]?.body ?? "";
			expect(body).not.toMatch(/Maria|Lopez|0107|Number given|not confirmed/);
			expect(body).toBe(
				"Left no request. They called from 416 555 0199 (not proof of who called). Nothing for you to do.",
			);
		},
	);

	test("a missed call is texted as one", async () => {
		await open();
		const id = await ended(d.w);
		await d.deps.db.execute(sql`delete from call_turns where call_id = ${id}`);
		await d.pass();
		expect(d.sender.sent[0]?.body).toBe(
			"Missed call from 416 555 0199. Nothing for you to do.",
		);
	});

	test("no log line and no audit row holds the note", async () => {
		await open();
		await ended(d.w);
		await ended(d.w, { endedAt: ago(2 * MINUTE) });
		d.sender.answers.push("unavailable", "throw");
		const logs: unknown[] = [];
		const settings = { ...ON, ...NOTES } as DeliverySettings;
		for (let i = 0; i < 3; i++) {
			await runPass(d.deps, settings, {
				sender: d.sender,
				log: (...line) => logs.push(line),
			});
			d.w.advance(3 * MINUTE);
		}
		expect(d.sender.sent.length).toBeGreaterThan(2);
		const kept = JSON.stringify([
			logs,
			await d.deps.db.select().from(auditEvents),
			await rows(d.w),
		]);
		expect(kept).not.toMatch(/Maria|Lopez|5550107|555 0107|0199|confirmed on/);
	});
});

describe("beside the others", () => {
	test("the customers' caps neither stop it nor see it", async () => {
		await open({ daily_cap: 0, daily_cap_per_recipient: 0 });
		await ended(d.w);
		await d.pass();
		expect(d.sender.sent).toHaveLength(1);
		const contact = await contactWith(d.w, null);
		await approve(d.w, await queued(d.w, contact));
		await d.pass({
			outbound_messages: true,
			daily_cap: 1,
			daily_cap_per_recipient: 1,
		});
		expect(d.sender.sent.map((m) => m.to)).toEqual([OWNER, contact.phone]);
	});

	test("emergencies first, notes last", async () => {
		await open({ owner_alerts: true, outbound_messages: true });
		await ended(d.w);
		await approve(d.w, await queued(d.w, await contactWith(d.w, null)));
		await alert(d.w);
		const order = (await candidates(d.deps, d.settings)).map((c) => c.source);
		expect(order[0]).toBe("owner_alert");
		expect(order.at(-1)).toBe("call_note");
		expect(order).toContain("outbound_message");
	});

	// C13. The column is one that only the note's own source reads; the first pass shows that.
	test("a broken source never stops an emergency", async () => {
		await open({
			owner_alerts: true,
			alert: { ...ON.alert, second: undefined },
		});
		await ended(d.w);
		await alert(d.w);
		await d.deps.db.execute(
			sql.raw("alter table calls rename column provider to provider_gone"),
		);
		const logs: unknown[] = [];
		const settings: DeliverySettings = {
			...ON,
			...NOTES,
			owner_alerts: true,
			alert: { ...ON.alert, second: undefined },
		};
		// The control: with the note off, the break is nobody's and the pass is whole.
		expect(
			await runPass(
				d.deps,
				{
					...settings,
					call_notes: false,
					owner_alerts: false,
					text_replies: true,
					outbound_messages: true,
				},
				{ sender: d.sender },
			),
		).toMatchObject({ errors: 0, sent: 0 });
		const report = await runPass(d.deps, settings, {
			sender: d.sender,
			log: (...line) => logs.push(line),
		});
		expect(d.sender.sent).toHaveLength(1);
		expect(d.sender.sent[0]?.body).toMatch(/^Emergency call:/);
		expect(report.errors).toBe(1);
		expect(JSON.stringify(logs)).toContain("call_note");
		expect(JSON.stringify(logs)).not.toMatch(
			/provider|column|relation|select/i,
		);
		await d.deps.db.execute(
			sql.raw("alter table calls rename column provider_gone to provider"),
		);
		await d.pass();
		expect(d.sender.sent).toHaveLength(2);
		expect(d.sender.sent[1]?.body).toBe(NOTE);
	});

	test("which source failed is said, by its kind", async () => {
		await open();
		await d.deps.db.execute(
			sql.raw("alter table calls rename column provider to provider_gone"),
		);
		const failed: DeliverySource[] = [];
		expect(
			await candidates(d.deps, d.settings, (source) => failed.push(source)),
		).toEqual([]);
		expect(failed).toEqual(["call_note"]);
	});

	// "A build that throws writes no row and is tried next pass."
	test("a note that cannot be built is not sent, and is tried again", async () => {
		await open();
		await ended(d.w);
		await d.deps.db.execute(
			sql.raw("alter table pending_actions rename to pending_actions_gone"),
		);
		expect(await d.pass()).toMatchObject({ sent: 0, errors: 1 });
		expect(await rows(d.w)).toEqual([]);
		await d.deps.db.execute(
			sql.raw("alter table pending_actions_gone rename to pending_actions"),
		);
		await d.pass();
		expect(d.sender.sent.map((m) => m.body)).toEqual([NOTE]);
	});

	test("the dry run says would send and writes nothing", async () => {
		await open();
		const id = await ended(d.w);
		const audits = (await d.deps.db.select().from(auditEvents)).length;
		expect(await dryRun(d.deps, d.settings)).toEqual([
			{ source: "call_note", source_id: id, would: "send", reason: null },
		]);
		expect(await rows(d.w)).toEqual([]);
		expect(d.sender.sent).toEqual([]);
		expect(await d.deps.db.select().from(auditEvents)).toHaveLength(audits);
		expect(
			await dryRun(d.deps, { ...d.settings, allow_list: { kind: "nobody" } }),
		).toMatchObject([{ would: "hold", reason: "not_allowed" }]);
	});

	test("the candidates are bounded and oldest first", async () => {
		await open();
		const ids: string[] = [];
		for (const minutes of [9, 3, 6])
			ids.push(
				await ended(d.w, {
					startedAt: ago((minutes + 5) * MINUTE),
					endedAt: ago(minutes * MINUTE),
				}),
			);
		const found = await callNoteCandidates(d.deps, d.settings, d.w.now());
		expect(found.map((c) => c.source_id)).toEqual([ids[0], ids[2], ids[1]]);
		expect(found[0]).toEqual({
			source: "call_note",
			source_id: ids[0],
			key: `call_note:${ids[0]}`,
			recipient_kind: "owner",
		});
		for (const over of [
			{ call_notes: false },
			{ since: undefined },
			{ alert: { ...ON.alert, first: undefined } },
		])
			expect(
				await callNoteCandidates(d.deps, { ...d.settings, ...over }, d.w.now()),
			).toEqual([]);
	});

	test("the note's text leaves the visit, the call and the ledger's other rows as they were", async () => {
		await open();
		const id = await ended(d.w);
		const state = async () => [
			await d.deps.db.select().from(calls).where(eq(calls.id, id)),
			await d.deps.db.select().from(appointments),
		];
		const was = await state();
		await d.pass();
		expect(await state()).toEqual(was);
		expect(
			await d.deps.db
				.select()
				.from(carrierDeliveries)
				.where(eq(carrierDeliveries.source, "call_note")),
		).toHaveLength(1);
	});
});
