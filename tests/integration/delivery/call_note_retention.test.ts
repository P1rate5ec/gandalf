// F-01, Task 10: a person erased, and data aged out, take the note with them: nothing waits to be
// sent, nothing is shown, and no table, audit row or log ever held a word of it. (A text already
// sent stays on the phone: docs/limitations.md.)
import { eq, sql } from "drizzle-orm";
import { afterEach, expect, test } from "vitest";
import {
	PUBLIC_WRITE_TABLES,
	WORKER_WRITE_TABLES,
} from "../../../src/db/runtime_role.js";
import {
	auditEvents,
	calls,
	carrierDeliveries,
	contacts,
} from "../../../src/db/schema.js";
import { buildCallNote } from "../../../src/services/call_note.js";
import type { DeliverySettings } from "../../../src/services/delivery/settings.js";
import { runPass } from "../../../src/services/delivery/worker.js";
import { getCallView } from "../../../src/services/inspection.js";
import { deleteContactData } from "../../../src/services/retention.js";
import { purgeExpiredPersonalData } from "../../../src/services/retention_age.js";
import { PERSONAL_DATA_COLUMNS } from "../../../src/services/retention_coverage.js";
import { DELETED, EXPIRED } from "../../../src/services/retention_markers.js";
import {
	ended,
	endedAlert,
	HOUR,
	MINUTE,
	NAME,
	NOTES,
	NUMBER,
} from "./call_note_support.js";
import { createDelivery, must, ON, OWNER, rows } from "./support.js";

let d: Awaited<ReturnType<typeof createDelivery>>;
let opened = false;
afterEach(async () => {
	if (opened) await d.close();
	opened = false;
});
const open = async (over: Partial<DeliverySettings> = {}) => {
	d = await createDelivery({ ...NOTES, ...over });
	opened = true;
	return d;
};
/** An ended call linked to a person on record. */
async function withContact(): Promise<{ callId: string; contactId: string }> {
	const [c] = await d.deps.db
		.insert(contacts)
		.values({ fullName: NAME, phoneE164: NUMBER })
		.returning();
	const contactId = c?.id ?? "";
	return { callId: await ended(d.w, { contactId }), contactId };
}

test("erasing a person closes a note waiting to be tried again", async () => {
	await open();
	const { contactId } = await withContact();
	d.sender.answers.push("unavailable");
	await d.pass();
	expect(await rows(d.w)).toMatchObject([{ state: "retry", toAddress: OWNER }]);
	await must(deleteContactData(d.deps, contactId, "owner"));
	for (let i = 0; i < 3; i++) {
		d.w.advance(60 * MINUTE);
		await d.pass();
	}
	expect(d.sender.sent).toHaveLength(1);
	expect(await rows(d.w)).toMatchObject([
		{ state: "blocked", errorCode: "contact_erased", toAddress: DELETED },
	]);
});

// Catches: a note of an erased call that says "No number on record", which is still a note of them.
test("erased before its text: nothing goes", async () => {
	await open();
	const { callId, contactId } = await withContact();
	await must(deleteContactData(d.deps, contactId, "owner"));
	await d.pass();
	d.w.advance(HOUR);
	await d.pass();
	expect(d.sender.sent).toEqual([]);
	expect(await rows(d.w)).toMatchObject([
		{ sourceId: callId, state: "blocked", errorCode: "erased" },
	]);
});

// The erasure lands between the list of candidates and the judging of one: the note is judged inside
// the ledger's own transaction, so it is seen.
test("erased while a pass is going: the next note of the pass does not go", async () => {
	await open();
	await ended(d.w, { endedAt: new Date(d.w.now().getTime() - 3 * MINUTE) });
	const { contactId } = await withContact();
	let done = false;
	d.sender.before = async () => {
		if (done) return;
		done = true;
		await must(deleteContactData(d.deps, contactId, "owner"));
	};
	await d.pass();
	expect(d.sender.sent).toHaveLength(1);
	expect((await rows(d.w)).map((r) => r.errorCode)).toContain("erased");
});

test("an erased call's reminder and page", async () => {
	await open({ ...NOTES, call_notes: false, owner_alerts: true });
	const [c] = await d.deps.db
		.insert(contacts)
		.values({ fullName: NAME, phoneE164: NUMBER })
		.returning();
	const { id, callId } = await endedAlert(d.w, { contactId: c?.id ?? null });
	await d.pass();
	await must(deleteContactData(d.deps, c?.id ?? "", "owner"));
	d.w.advance(ON.alert.chase_ms);
	await d.pass();
	expect(d.sender.sent).toHaveLength(2);
	expect(d.sender.sent[1]?.body).toMatch(
		new RegExp(
			`^Emergency call \\(reminder 2\\): .* Alert ${id.slice(0, 8)}\\.$`,
		),
	);
	expect(await getCallView(d.deps, callId)).toMatchObject({
		ok: true,
		value: { note: { state: "not_kept" } },
	});
});

test("by age: the address goes and the note of the call is No longer kept", async () => {
	await open();
	const { callId } = await withContact();
	const silent = await ended(d.w, { fromE164: null });
	await d.pass();
	expect(d.sender.sent).toHaveLength(2);
	d.w.advance((d.deps.config.retention.record_days + 2) * 24 * HOUR);
	await purgeExpiredPersonalData(d.deps, d.w.now());
	for (const row of await rows(d.w))
		expect([EXPIRED, DELETED]).toContain(row.toAddress);
	for (const id of [callId, silent])
		expect(await buildCallNote(d.deps, id)).toEqual({ state: "not_kept" });
	await d.pass({ since: new Date(0), max_age_ms: 10_000 * 24 * HOUR });
	expect(d.sender.sent).toHaveLength(2);
});

test("the ledger, the audit and the logs hold no word of any note", async () => {
	await open();
	const { callId, contactId } = await withContact();
	await ended(d.w);
	d.sender.answers.push("unavailable", "rejected");
	const logs: unknown[] = [];
	const settings = { ...ON, ...NOTES, owner_alerts: true } as DeliverySettings;
	await endedAlert(d.w);
	for (let i = 0; i < 3; i++) {
		await runPass(d.deps, settings, {
			sender: d.sender,
			log: (...line) => logs.push(line),
		});
		d.w.advance(ON.alert.chase_ms);
	}
	expect(d.sender.sent.some((m) => m.body.includes(NAME))).toBe(true);
	await must(deleteContactData(d.deps, contactId, "owner"));
	const kept = JSON.stringify([
		logs,
		await d.deps.db.select().from(carrierDeliveries),
		await d.deps.db.select().from(auditEvents),
	]);
	expect(kept).not.toMatch(/Maria|Lopez|5550107|555 0107|5550199|confirmed on/);
	expect(
		await d.deps.db
			.select({ from: calls.fromE164 })
			.from(calls)
			.where(eq(calls.id, callId)),
	).toEqual([{ from: null }]);
});

// Catches: a stored copy of the note anywhere (a page cache, a column, a table of its own).
test("no table holds the words of the note", async () => {
	await open();
	await ended(d.w);
	await d.pass();
	const body = d.sender.sent[0]?.body ?? "";
	expect(body).toContain("(confirmed on this call)");
	const names = await d.deps.db.execute(
		sql`select table_name from information_schema.tables where table_schema = 'public'`,
	);
	for (const { table_name } of names.rows as { table_name: string }[]) {
		const held = await d.deps.db.execute(
			sql.raw(
				`select count(*)::int as n from "${table_name}" t where t::text like '%confirmed on this call%' or t::text like '%Nothing for you to do%'`,
			),
		);
		expect(held.rows[0], table_name).toEqual({ n: 0 });
	}
});

test("nothing to classify, and no privilege gained", () => {
	expect(PERSONAL_DATA_COLUMNS).toHaveLength(88);
	expect([...WORKER_WRITE_TABLES]).toEqual(["process_heartbeats"]);
	expect([...PUBLIC_WRITE_TABLES].sort()).toEqual([
		"appointments",
		"audit_events",
		"buy_leads",
		"calendar_feeds",
		"call_turns",
		"calls",
		"carrier_deliveries",
		"consent_records",
		"contacts",
		"follow_up_outbox",
		"follow_up_queue",
		"follow_up_task_keys",
		"inbound_messages",
		"job_sites",
		"lead_photos",
		"leads",
		"message_opt_outs",
		"negotiation_events",
		"outbound_messages",
		"owner_alerts",
		"pending_actions",
		"product_requests",
		"tasks",
		"tool_invocations",
		"web_inquiries",
	]);
});
