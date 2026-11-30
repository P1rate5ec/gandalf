// F-01, Task 9: the emergency's reminders carry the note. The first text, and every text to the
// second person, stay byte for byte as they are; whatever happens to the note, the emergency goes.
import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import {
	callTurns,
	contacts,
	ownerAlerts,
	pendingActions,
} from "../../../src/db/schema.js";
import { noteText } from "../../../src/domain/call_note/note.js";
import { CARD_REDACTION_MARK } from "../../../src/domain/safety/index.js";
import { recordAudit } from "../../../src/services/audit.js";
import { buildCallNote } from "../../../src/services/call_note.js";
import type { DeliverySettings } from "../../../src/services/delivery/settings.js";
import { runPass } from "../../../src/services/delivery/worker.js";
import { deleteContactData } from "../../../src/services/retention.js";
import {
	CARD_LIKE_A_PHONE,
	LEAK,
	revealed,
} from "../../unit/receptionist/card_parts_support.js";
import { confirmedOn, ended, endedAlert, NAME } from "./call_note_support.js";
import {
	alert,
	createDelivery,
	must,
	ON,
	OWNER,
	rows,
	SECOND,
} from "./support.js";

const CHASE = ON.alert.chase_ms;
const TODAY = (id: string, n?: number) =>
	`Emergency call${n === undefined ? "" : ` (reminder ${n})`}: a caller reported something urgent and nobody has acknowledged it yet. Open the urgent task now. Alert ${id.slice(0, 8)}.`;
/** Only the alerts: `outbound_messages` and `follow_ups` read tables of their own. */
const ALERTS: Partial<DeliverySettings> = {
	call_notes: false,
	outbound_messages: false,
	follow_ups: false,
	text_replies: false,
};

let d: Awaited<ReturnType<typeof createDelivery>>;
afterEach(() => d?.close());
const open = async (over: Partial<DeliverySettings> = {}) => {
	d = await createDelivery({ ...ALERTS, ...over });
	return d;
};
const bodies = (to: string) =>
	d.sender.sent.filter((m) => m.to === to).map((m) => m.body);
const textOf = async (callId: string) => {
	const note = await buildCallNote(d.deps, callId);
	return note === undefined ? null : noteText(note);
};
async function chase(n: number, over: Partial<DeliverySettings> = {}) {
	for (let i = 0; i < n; i++) {
		if (i > 0) d.w.advance(CHASE);
		await d.pass(over);
	}
}
const rename = (from: string, to: string) =>
	d.deps.db.execute(sql.raw(`alter table ${from} rename to ${to}`));

test("first as today, second with the note, the second person as today", async () => {
	await open();
	const { id, callId } = await endedAlert(d.w);
	await chase(4);
	expect(bodies(OWNER)).toHaveLength(2);
	expect(bodies(OWNER)[0]).toBe(TODAY(id));
	const note = await textOf(callId);
	expect(note).toContain(`${NAME} (confirmed on this call).`);
	expect(note).toContain("Urgent.");
	expect(bodies(OWNER)[1]).toBe(`${TODAY(id, 2)} ${note}`);
	expect(bodies(SECOND)).toEqual([TODAY(id), TODAY(id, 2)]);
});

// Catches: a note that changes when, to whom or under which key an emergency goes. The same alert on
// a call still going on is told by the same keys at the same moments.
test("the note changes neither the keys, the people nor the moments", async () => {
	const seen: unknown[] = [];
	for (const endedAt of [undefined, null]) {
		await open();
		const { id } = await endedAlert(
			d.w,
			endedAt === undefined ? {} : { endedAt },
		);
		await chase(5);
		seen.push(
			(await rows(d.w)).map((r) => [
				r.idempotencyKey.replace(id, "<id>"),
				r.toAddress,
				r.channel,
				r.contactId,
				r.state,
				r.createdAt.getTime(),
			]),
		);
		if (endedAt === undefined) await d.close();
	}
	expect(seen[0]).toEqual(seen[1]);
	expect(seen[0]).toHaveLength(4);
});

describe("today's words, byte for byte", () => {
	test("a call still going on", async () => {
		await open();
		const { id } = await endedAlert(d.w, { endedAt: null, endReason: null });
		await chase(2);
		expect(bodies(OWNER)).toEqual([TODAY(id), TODAY(id, 2)]);
	});

	// C8.
	test("whatsapp", async () => {
		await open({ alert: { ...ON.alert, channel: "whatsapp" } });
		const { id } = await endedAlert(d.w);
		await chase(4);
		expect(bodies(OWNER)).toEqual([TODAY(id), TODAY(id, 2)]);
		expect(bodies(SECOND)).toEqual([TODAY(id), TODAY(id, 2)]);
		expect(new Set(d.sender.sent.map((m) => m.channel))).toEqual(
			new Set(["whatsapp"]),
		);
	});

	test("an erased call, with not one fact", async () => {
		await open();
		const [c] = await d.deps.db
			.insert(contacts)
			.values({ fullName: NAME, phoneE164: "+14165550107" })
			.returning();
		const { id } = await endedAlert(d.w, { contactId: c?.id ?? null });
		await d.pass();
		await must(deleteContactData(d.deps, c?.id ?? "", "owner"));
		d.w.advance(CHASE);
		await d.pass();
		expect(bodies(OWNER)).toEqual([TODAY(id), TODAY(id, 2)]);
	});

	test("every text to the second person, however many", async () => {
		await open({ alert: { ...ON.alert, max_per_person: 3 } });
		const { id } = await endedAlert(d.w);
		await chase(6);
		expect(bodies(SECOND)).toEqual([TODAY(id), TODAY(id, 2), TODAY(id, 3)]);
		expect(
			bodies(OWNER)
				.slice(1)
				.every((b) => b.includes(NAME)),
		).toBe(true);
	});
});

describe("nothing at all, as today", () => {
	test.each([{ isSimulated: true }, { isSeeded: true }])("%j", async (over) => {
		await open();
		await endedAlert(d.w, over);
		await chase(4);
		expect(d.sender.sent).toEqual([]);
	});

	test("acknowledged before the reminder", async () => {
		await open();
		const { id } = await endedAlert(d.w);
		await d.pass();
		await d.deps.db
			.update(ownerAlerts)
			.set({ acknowledgedAt: d.w.now(), acknowledgedBy: "the owner" })
			.where(eq(ownerAlerts.id, id));
		d.w.advance(CHASE);
		await d.pass();
		expect(bodies(OWNER)).toEqual([TODAY(id)]);
	});
});

describe("the note never stops or delays it (Review Focus 3)", () => {
	// Each is a table only the note reads here: the control is the first text of another alert, which
	// goes with the table gone (green today). In PostgreSQL a query that fails aborts the emergency's
	// own transaction, so a plain try is not enough.
	test.each(["appointments", "pending_actions", "leads"])(
		"%s cannot be read",
		async (table) => {
			await open({
				alert: { ...ON.alert, second: undefined, max_per_person: 3 },
			});
			const { id, callId } = await endedAlert(d.w);
			await d.pass();
			d.w.advance(CHASE);
			await rename(table, `${table}_gone`);
			const other = await alert(d.w);
			const report = await d.pass();
			expect(report).toMatchObject({ sent: 2, errors: 0 });
			expect(bodies(OWNER)).toEqual(
				expect.arrayContaining([TODAY(id, 2), TODAY(other)]),
			);
			const last = (await rows(d.w)).filter((r) => r.sourceId === id);
			expect(last).toMatchObject([
				{ source: "owner_alert", state: "sent" },
				{ source: "owner_alert", state: "sent" },
			]);
			// Put back, the next one carries the note: nothing else was wrong.
			await rename(`${table}_gone`, table);
			d.w.advance(CHASE);
			await d.pass();
			expect(bodies(OWNER)).toContain(
				`${TODAY(id, 3)} ${await textOf(callId)}`,
			);
		},
	);

	test("a row nobody can make sense of", async () => {
		await open();
		const { id, callId } = await endedAlert(d.w);
		await d.deps.db
			.update(pendingActions)
			.set({ payload: [{ full_name: 7 }], result: "x" });
		await d.pass();
		d.w.advance(CHASE);
		expect(await d.pass()).toMatchObject({ sent: 1, errors: 0 });
		expect(bodies(OWNER)[1]?.startsWith(TODAY(id, 2))).toBe(true);
		expect(bodies(OWNER)[1]).not.toMatch(/Maria|undefined|null|\[object/);
		expect(await textOf(callId)).not.toBeNull();
	});
});

// The two-part card: the digits are in the confirmed row, and in no text (Review Focus 2).
test("card digits on the call are in no reminder", async () => {
	await open();
	const { id, callId } = await endedAlert(d.w, { fromE164: null });
	await d.deps.db.update(pendingActions).set({
		payload: { full_name: NAME, phone_e164: "+14012888888" },
	});
	await d.deps.db
		.update(callTurns)
		.set({ text: CARD_REDACTION_MARK })
		.where(eq(callTurns.callId, callId));
	await recordAudit(d.deps.db, {
		actor_type: "system",
		action: "card_redacted",
		call_id: callId,
		data: { count: 1 },
		at: new Date(d.w.now().getTime() - 90_000),
	});
	await chase(4);
	expect(bodies(OWNER)[1]).toContain(NAME);
	for (const m of d.sender.sent)
		expect(
			revealed(m.body.replaceAll(id.slice(0, 8), ""), CARD_LIKE_A_PHONE),
		).toBeLessThan(LEAK);
});

test("a hostile name is stripped on its way", async () => {
	await open();
	const { callId } = await endedAlert(d.w);
	await d.deps.db.update(pendingActions).set({
		payload: { full_name: "Maria‮ https://evil.example/x" },
	});
	await chase(2);
	expect(bodies(OWNER)[1]).toContain("Maria (confirmed on this call).");
	expect(bodies(OWNER)[1]).not.toMatch(/evil|http|‮/);
	expect(await textOf(callId)).not.toMatch(/evil/);
});

// C12.
describe("the two switches", () => {
	test("the fifth switch off changes nothing here", async () => {
		await open({ call_notes: false });
		const { id, callId } = await endedAlert(d.w);
		await chase(2);
		expect(bodies(OWNER)).toEqual([
			TODAY(id),
			`${TODAY(id, 2)} ${await textOf(callId)}`,
		]);
	});

	test("on, the call's own note comes too, once", async () => {
		await open({ call_notes: true });
		const { id, callId } = await endedAlert(d.w);
		await chase(2);
		expect(bodies(OWNER)).toHaveLength(3);
		const keys = (await rows(d.w)).map((r) => r.idempotencyKey);
		expect(keys.filter((k) => k === `call_note:${callId}`)).toHaveLength(1);
		expect(bodies(OWNER)[0]).toBe(TODAY(id));
	});

	test("alerts off, notes on: the note and no emergency text", async () => {
		await open({ owner_alerts: false, call_notes: true });
		await endedAlert(d.w);
		await chase(2);
		expect(bodies(OWNER)).toHaveLength(1);
		expect(bodies(OWNER)[0]).not.toContain("Emergency call");
	});

	test("a reminder is not one of the fifty, and not a customer's", async () => {
		await open();
		await endedAlert(d.w);
		await chase(2, { daily_cap: 0, daily_cap_per_recipient: 0 });
		expect(bodies(OWNER)).toHaveLength(2);
	});
});

test("the note of a reminder is as it is then", async () => {
	await open();
	const { id, callId } = await endedAlert(d.w);
	await d.pass();
	await confirmedOn(d.w, callId, { full_name: "Marla Lopez" });
	d.w.advance(CHASE);
	await d.pass();
	expect(bodies(OWNER)[1]).toContain("Marla Lopez");
	expect(bodies(OWNER)[1]?.startsWith(TODAY(id, 2))).toBe(true);
	// Another call's words are in none.
	await ended(d.w, {}, { full_name: "Somebody Else" });
	d.w.advance(CHASE);
	await d.pass();
	expect(d.sender.sent.map((m) => m.body).join(" ")).not.toContain("Somebody");
});

// Security review S-6 (coordinator's ruling): the reminder carries the note only for a call whose
// provider is one the note itself is texted for (CALL_NOTE_PROVIDERS). Any other emergency's
// reminder goes as before, without it.
test.each(["testphone", "text_web_chat", "something_new"])(
	"S-6: a %s emergency's reminder goes as today, without the note",
	async (provider) => {
		await open();
		const { id } = await endedAlert(d.w, { provider });
		await chase(2);
		expect(bodies(OWNER)).toEqual([TODAY(id), TODAY(id, 2)]);
	},
);

// Security review S-7 (coordinator's ruling): a note that cannot be built is not swallowed in
// silence. The reminder still goes, and the pass's log has one line of kind "call_note_unbuilt"
// with nothing of the note, the name or a number in it.
test("S-7: a reminder whose note cannot be built still goes, and says so in one log line", async () => {
	await open({ alert: { ...ON.alert, second: undefined } });
	const { id } = await endedAlert(d.w);
	await d.pass();
	d.w.advance(CHASE);
	await rename("pending_actions", "pending_actions_gone");
	const logs: [string, Record<string, unknown>][] = [];
	const report = await runPass(
		d.deps,
		{ ...d.settings, alert: { ...ON.alert, second: undefined } },
		{ sender: d.sender, log: (event, fields) => logs.push([event, fields]) },
	);
	await rename("pending_actions_gone", "pending_actions");
	expect(report).toMatchObject({ sent: 1, errors: 0 });
	expect(bodies(OWNER)).toEqual([TODAY(id), TODAY(id, 2)]);
	const unbuilt = logs.filter(([event]) => event === "call_note_unbuilt");
	expect(unbuilt).toHaveLength(1);
	expect(JSON.stringify(logs)).not.toMatch(
		/Maria|Lopez|0107|0199|confirmed|Urgent|request|pending_actions|relation/i,
	);
});

// Security review S-8, Bobby's ruling (via the CTO, 2026-11-29): PAGE ONLY. The reminder's note is
// the owner's text too: what the caller never agreed to is not in it.
test("S-8: a reminder's note leaves out a proposal never agreed to", async () => {
	await open();
	const { id, callId } = await endedAlert(d.w);
	await d.deps.db
		.update(pendingActions)
		.set({ status: "expired", result: null })
		.where(eq(pendingActions.callId, callId));
	await chase(2);
	const reminder = bodies(OWNER)[1] ?? "";
	expect(reminder.startsWith(`${TODAY(id, 2)} `)).toBe(true);
	expect(reminder).toContain("Urgent.");
	expect(reminder).not.toMatch(/Maria|Lopez|0107|Number given|not confirmed/);
});
