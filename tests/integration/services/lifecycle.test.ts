import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type {
	LeadSpool,
	SpoolRecord,
} from "../../../src/adapters/spool/port.js";
import {
	appointments,
	calls,
	callTurns,
	contacts,
	jobSites,
	leads,
	outboundMessages,
	tasks,
} from "../../../src/db/schema.js";
import { bookAppointment } from "../../../src/services/booking.js";
import { appendTurn, startCall } from "../../../src/services/calls.js";
import {
	upsertLeadForCall,
	upsertTaskForCall,
} from "../../../src/services/intake.js";
import { queueMessage } from "../../../src/services/outbox.js";
import { checkDatabase } from "../../../src/services/readiness.js";
import {
	deleteContactData,
	purgeExpiredTranscripts,
} from "../../../src/services/retention.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import {
	confirmDetailsOnCall,
	contactIdOfCall,
} from "../../support/confirmed_details.js";
import { expectPresent } from "../../support/narrow.js";
import {
	auditRows,
	createTestDeps,
	SCHEDULING_CONFIG,
	type TestDeps,
} from "./support.js";

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps(SCHEDULING_CONFIG);
});
afterEach(async () => {
	await deps.close();
});

async function call(id: string, from: string | null = "+14165550101") {
	return (
		await startCall(deps, {
			provider: "sim",
			provider_call_id: id,
			from_e164: from,
			to_e164: null,
			is_simulated: true,
		})
	).call.id;
}

describe("outbox", () => {
	test("queues pending approval with a deterministic idempotency key; nothing is sent", async () => {
		const callId = await call("c1");
		const first = await queueMessage(deps, {
			call_id: callId,
			contact_id: null,
			channel: "sms",
			to_address: "+14165550101",
			template: "confirm",
			body: "hi",
		});
		const again = await queueMessage(deps, {
			call_id: callId,
			contact_id: null,
			channel: "sms",
			to_address: "+14165550101",
			template: "confirm",
			body: "hi",
		});
		expect(again.message_id).toBe(first.message_id);
		expect(again.created).toBe(false);
		const rows = await deps.db.select().from(outboundMessages);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			status: "pending_approval",
			sentAt: null,
			idempotencyKey: `${callId}:confirm:sms`,
		});
	});
});

describe("retention (R-21)", () => {
	test("deleteContactData removes personal text and leaves a tombstone with only ids and counts", async () => {
		const callId = await call("c1");
		await appendTurn(deps, callId, {
			role: "caller",
			kind: "speech",
			text: "I'm Ana Lima at 12 King St",
		});
		// Wave 3 task 4 (K-08): details are confirmed on the call, as a call does; a direct
		// confirmed save no longer lets a call book.
		await confirmDetailsOnCall(deps, callId, {
			full_name: "Ana Lima",
			phone_e164: "+14165550101",
			email: "ana@example.com",
			address: "12 King St",
		});
		const saved = { contact_id: await contactIdOfCall(deps, callId) };
		await upsertLeadForCall(deps, callId, {
			kind: "construction",
			job_type: "deck",
			details: "Ana's back deck",
			location_text: "King St",
		});
		await upsertTaskForCall(deps, callId, {
			kind: "callback",
			title: "Call Ana",
			body: "Ana Lima wants a call",
		});
		const booked = await bookAppointment(deps, {
			call_id: callId,
			contact_id: saved.contact_id,
			starts_at: new Date("2030-01-08T15:00:00.000Z"),
			purpose: "Ana deck",
		});
		// The erase below must have an appointment to scrub: a refused booking fails here.
		expect(booked.ok).toBe(true);
		expect(await deps.db.select().from(appointments)).toHaveLength(1);
		await queueMessage(deps, {
			call_id: callId,
			contact_id: saved.contact_id,
			channel: "email",
			to_address: "ana@example.com",
			template: "t",
			body: "Hi Ana",
		});

		const result = await deleteContactData(deps, saved.contact_id, "admin");
		expect(result.ok).toBe(true);

		const dump = JSON.stringify([
			await deps.db.select().from(contacts),
			await deps.db.select().from(jobSites),
			await deps.db.select().from(callTurns),
			await deps.db.select().from(calls),
			await deps.db.select().from(leads),
			await deps.db.select().from(tasks),
			await deps.db.select().from(appointments),
			await deps.db.select().from(outboundMessages),
		]);
		for (const secret of ["Ana", "King", "ana@example.com", "4165550101"])
			expect(dump).not.toContain(secret);
		const [contact] = await deps.db.select().from(contacts);
		expect(expectPresent(contact).deletedAt).not.toBeNull();
		const [message] = await deps.db.select().from(outboundMessages);
		expect(message?.status).toBe("cancelled");
		const tombstone = await auditRows(deps.db, "contact_deleted");
		expect(tombstone).toHaveLength(1);
		expect(tombstone[0]?.entityId).toBe(saved.contact_id);
		expect(JSON.stringify(tombstone[0]?.data)).not.toMatch(/Ana|King|example/);
		expect(await deleteContactData(deps, saved.contact_id, "admin")).toEqual({
			ok: false,
			error: { code: "already_deleted" },
		});
	});

	test("purgeExpiredTranscripts blanks turns older than transcript_days only", async () => {
		const oldCall = await call("old");
		await appendTurn(deps, oldCall, {
			role: "caller",
			kind: "speech",
			text: "old words",
		});
		deps.clock.advance(91 * 86_400_000);
		const newCall = await call("new");
		await appendTurn(deps, newCall, {
			role: "caller",
			kind: "speech",
			text: "new words",
		});
		const purged = await purgeExpiredTranscripts(deps, deps.clock.now());
		expect(purged.turns).toBe(1);
		const rows = await deps.db.select().from(callTurns);
		expect(rows.map((r) => r.text).sort()).toEqual(["[expired]", "new words"]);
	});
});

function record(id: string): SpoolRecord {
	return {
		spool_id: id,
		recorded_at: "2030-01-07T14:00:00.000Z",
		call: {
			provider: "sim",
			provider_call_id: `spooled-${id}`,
			from_e164: "+14165550123",
			to_e164: null,
		},
		captured: {
			name: "Dee",
			phone: "416 555 0123",
			need_summary: "leaky roof",
		},
		turns: [
			{ role: "caller", text: "my roof leaks" },
			{ role: "assistant", text: "someone will call you back" },
		],
		reason: "database_unavailable",
	};
}

describe("spool replay (R-13)", () => {
	test("imports once even when the spool never marks records replayed", async () => {
		const records = [record("00000000-0000-4000-8000-00000000aaa1")];
		const forgetful: LeadSpool = {
			append: async () => undefined,
			readPending: async () => ({ records, corrupt_lines: [] }),
			markReplayed: async () => undefined,
		};
		const first = await replaySpool(forgetful, deps);
		const second = await replaySpool(forgetful, deps);
		expect(first.imported).toBe(1);
		expect(second.imported).toBe(0);
		expect(second.already_imported).toBe(1);
		expect(await deps.db.select().from(calls)).toHaveLength(1);
		expect(await deps.db.select().from(callTurns)).toHaveLength(2);
		const callbacks = await deps.db
			.select()
			.from(tasks)
			.where(eq(tasks.kind, "callback"));
		expect(callbacks).toHaveLength(1);
		expect(callbacks[0]?.title).toMatch(/outage/i);
		const [contact] = await deps.db.select().from(contacts);
		expect(contact?.phoneE164).toBe("+14165550123");
		expect(contact?.phoneVerifiedAt).toBeNull();
	});

	test("with the file spool, a second run finds nothing pending", async () => {
		const dir = await mkdtemp(join(tmpdir(), "spool-"));
		try {
			const spool = new FileLeadSpool(dir);
			await spool.append(record("00000000-0000-4000-8000-00000000bbb1"));
			expect((await replaySpool(spool, deps)).imported).toBe(1);
			const again = await replaySpool(spool, deps);
			expect(again.imported + again.already_imported).toBe(0);
			expect(await deps.db.select().from(calls)).toHaveLength(1);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});

describe("readiness", () => {
	test("checkDatabase reports ok, and a closed database as a typed failure", async () => {
		expect(await checkDatabase(deps.db)).toEqual({ ok: true });
		const other = await createTestDeps();
		await other.close();
		expect(await checkDatabase(other.db)).toMatchObject({
			ok: false,
			code: "database_unavailable",
		});
	});
});
