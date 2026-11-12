// Held-out integration checks by the independent verifier (Phase 1a).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../src/adapters/spool/port.js";
import {
	appointments,
	calls,
	negotiationPolicies,
	pendingActions,
	productRequests,
	products,
	tasks,
} from "../../src/db/schema.js";
import { startCall } from "../../src/services/calls.js";
import { evaluateOffer } from "../../src/services/negotiation.js";
import { deleteContactData } from "../../src/services/retention.js";
import { replaySpool } from "../../src/services/spool_replay.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	type TestDeps,
} from "../integration/services/support.js";
import { CallHarness } from "../integration/tools/harness.js";

const open: TestDeps[] = [];
afterEach(async () => {
	while (open.length > 0) await open.pop()?.close();
});
async function harness(config: unknown = {}, from = "+14165550101") {
	const h = await CallHarness.open({ config, from });
	open.push(h.deps);
	return h;
}
const SLOT = "2030-01-08T15:00:00.000Z";

describe("held-out R-05 confirmation", () => {
	test("(a) confirmation id from a DIFFERENT call is refused and commits nothing", async () => {
		const h = await harness({ locale: { default_country: "CA" } });
		const proposed = await h.tool("save_caller_details", {
			full_name: "Ana Lima",
			phone: "416 555 0101",
		});
		const other = await h.otherCall("call-2", "+14165550202");
		await other.callerSays("yes");
		await h.callerSays("yes");
		const r = await other.tool("confirm_action", {
			confirmation_id: proposed.data?.confirmation_id,
		});
		expect(r.status).not.toBe("ok");
		const rows = await h.deps.db.select().from(pendingActions);
		expect(rows.every((x) => x.status === "proposed")).toBe(true);
	});

	test("(b) confirm exactly at expiry is refused; 1 ms before is accepted", async () => {
		const h = await harness({ locale: { default_country: "CA" } });
		const p1 = await h.tool("save_caller_details", { full_name: "Ana Lima" });
		await h.callerSays("yes");
		h.deps.clock.advance(180_000); // ttl default 180 s
		expect(
			(
				await h.tool("confirm_action", {
					confirmation_id: p1.data?.confirmation_id,
				})
			).status,
		).not.toBe("ok");
		const p2 = await h.tool("save_caller_details", { full_name: "Ana Lima" });
		await h.callerSays("yes");
		h.deps.clock.advance(179_999);
		expect(
			(
				await h.tool("confirm_action", {
					confirmation_id: p2.data?.confirmation_id,
				})
			).status,
		).toBe("ok");
	});

	test("(c1) two concurrent confirmations of one pending action: exactly one ok", async () => {
		const h = await harness(SCHEDULING_CONFIG);
		await h.saveContact();
		const p = await h.tool("book_appointment", {
			starts_at: SLOT,
			purpose: "deck",
		});
		await h.callerSays("yes");
		const ctx = await h.ctx();
		const [a, b] = await Promise.all([
			h.registry.execute(
				ctx,
				"confirm_action",
				{ confirmation_id: p.data?.confirmation_id },
				"race-a",
			),
			h.registry.execute(
				ctx,
				"confirm_action",
				{ confirmation_id: p.data?.confirmation_id },
				"race-b",
			),
		]);
		expect([a.status, b.status].filter((s) => s === "ok")).toHaveLength(1);
		expect(await h.deps.db.select().from(appointments)).toHaveLength(1);
	});

	test("(c2) two calls racing to book the same slot: exactly one booked", async () => {
		const h = await harness(SCHEDULING_CONFIG);
		await h.saveContact();
		const o = await h.otherCall("call-2", "+14165550202");
		await o.saveContact("Ben Ode", "+1 416 555 0202");
		const pa = await h.tool("book_appointment", {
			starts_at: SLOT,
			purpose: "a",
		});
		const pb = await o.tool("book_appointment", {
			starts_at: SLOT,
			purpose: "b",
		});
		await h.callerSays("yes");
		await o.callerSays("yes");
		const [ca, cb] = [await h.ctx(), await o.ctx()];
		const [a, b] = await Promise.all([
			h.registry.execute(
				ca,
				"confirm_action",
				{ confirmation_id: pa.data?.confirmation_id },
				"ra",
			),
			o.registry.execute(
				cb,
				"confirm_action",
				{ confirmation_id: pb.data?.confirmation_id },
				"rb",
			),
		]);
		expect([a.status, b.status].filter((s) => s === "ok")).toHaveLength(1);
		const booked = (await h.deps.db.select().from(appointments)).filter(
			(x) => x.status === "booked",
		);
		expect(booked).toHaveLength(1);
	});
});

describe("held-out R-08 scheduling boundaries", () => {
	test("(d1) slot exactly at the minimum lead time is offered/bookable, one minute earlier is not", async () => {
		// clock 2030-01-07T15:00Z (10:00 Toronto), lead 60 min => 11:00 local = 16:00Z is the first slot.
		const h = await harness(SCHEDULING_CONFIG);
		const slots = await h.tool("find_appointment_slots", {
			from_date: "2030-01-07",
			to_date: "2030-01-07",
		});
		const list = (slots.data?.slots ?? []) as { starts_at: string }[];
		expect(list[0]?.starts_at).toBe("2030-01-07T16:00:00.000Z");
		await h.saveContact();
		const early = await h.tool("book_appointment", {
			starts_at: "2030-01-07T15:59:00.000Z",
			purpose: "x",
		});
		expect(early.status).not.toBe("needs_confirmation");
	});

	test("(d2) across the DST change (Toronto 2030-03-10) local 09:00 maps to 13:00Z after, 14:00Z before", async () => {
		const h = await harness({
			...SCHEDULING_CONFIG,
			scheduling: { ...SCHEDULING_CONFIG.scheduling, max_days_ahead: 90 },
		});
		h.deps.clock.set(new Date("2030-03-07T15:00:00.000Z"));
		const before = await h.tool("find_appointment_slots", {
			from_date: "2030-03-08",
			to_date: "2030-03-08",
		});
		const after = await h.tool("find_appointment_slots", {
			from_date: "2030-03-11",
			to_date: "2030-03-11",
		});
		expect(
			((before.data?.slots ?? []) as { starts_at: string }[])[0]?.starts_at,
		).toBe("2030-03-08T14:00:00.000Z");
		expect(
			((after.data?.slots ?? []) as { starts_at: string }[])[0]?.starts_at,
		).toBe("2030-03-11T13:00:00.000Z");
	});
});

const POLICY = {
	version: 3,
	currency: "CAD",
	category_rules: {
		tile: { minimum_price_cents: 8_100, max_discount_bps: 1_900 },
	},
	escalation: { quantity_above: 100 },
	required_terms: { validity_days: 7, deposit_bps: 2_500 },
	approval: "owner_required",
	max_counter_rounds: 2,
};
const FLOOR = 8_100;

async function negotiationDeps(
	policy: unknown,
	approved = true,
	currency = "CAD",
) {
	const deps = await createTestDeps({});
	open.push(deps);
	await deps.db.insert(products).values({
		sku: "TILE-01",
		name: "Slate Tile",
		category: "tile",
		listPriceCents: 10_000,
		currency,
		quantityOnHand: 400,
	});
	if (policy !== null)
		await deps.db.insert(negotiationPolicies).values({
			version: 3,
			status: "active",
			rules: policy,
			approvedBy: approved ? "owner" : null,
			approvedAt: approved ? deps.clock.now() : null,
		});
	const { call } = await startCall(deps, {
		provider: "sim",
		provider_call_id: `n-${Math.random()}`,
		from_e164: "+14165550101",
		to_e164: null,
		is_simulated: true,
	});
	const ask = async (cents: number, quantity = 2) => {
		const r = await evaluateOffer(deps, {
			call_id: call.id,
			sku: "TILE-01",
			quantity,
			offered_unit_price_cents: cents,
			claimed_conditions: [],
			bundle_skus: [],
		});
		if (!r.ok) throw new Error("unknown product");
		return r.value.decision;
	};
	return { deps, ask, callId: call.id };
}

describe("held-out R-10 negotiation", () => {
	test("(e1) floor-1, floor, floor+1 at every round: never accepted below floor", async () => {
		for (const delta of [-1, 0, 1]) {
			const { ask } = await negotiationDeps(POLICY);
			for (let round = 0; round < 4; round++) {
				const d = await ask(FLOOR + delta);
				if (delta < 0) expect(d.kind).not.toBe("accept");
				if (d.kind === "accept")
					expect(d.unit_price_cents ?? 0).toBeGreaterThanOrEqual(FLOOR);
				if (delta !== 0)
					expect(
						JSON.stringify(d).match(/\d+/g)?.map(Number) ?? [],
					).not.toContain(FLOOR); // the floor may appear only as the caller's own offer echoed back
			}
		}
	});

	test("(e2) active but unapproved policy => disabled", async () => {
		const { ask } = await negotiationDeps(POLICY, false);
		expect((await ask(9_999)).kind).toBe("disabled");
	});

	test("(e3) a second active row cannot be inserted with raw SQL", async () => {
		const { deps } = await negotiationDeps(POLICY);
		await expect(
			deps.db.execute(
				sql`INSERT INTO negotiation_policies (version, status, rules, approved_by, approved_at) VALUES (4, 'active', '{}'::jsonb, 'x', now())`,
			),
		).rejects.toThrow();
	});

	test("(e4) currency mismatch is never accepted", async () => {
		const { ask } = await negotiationDeps(POLICY, true, "USD");
		expect((await ask(10_000)).kind).not.toBe("accept");
	});

	test("(e5) absurd quantity escalates, never accepts", async () => {
		const { ask } = await negotiationDeps(POLICY);
		const d = await ask(10_000, 1_000_000_000);
		expect(d.kind).not.toBe("accept");
	});

	test("(e6) quantity escalation boundary: 100 not escalated for quantity, 101 escalated", async () => {
		const a = await negotiationDeps(POLICY);
		expect((await a.ask(10_000, 100)).kind).toBe("accept");
		const b = await negotiationDeps(POLICY);
		expect((await b.ask(10_000, 101)).kind).toBe("escalate");
	});

	test("(e7) floor must not be discoverable by repeated probing within one call", async () => {
		const { ask } = await negotiationDeps(POLICY);
		await ask(1); // counters use up the rounds
		await ask(1);
		let lo = 1;
		let hi = 10_000;
		let calls = 0;
		while (lo < hi && calls < 40) {
			const mid = Math.floor((lo + hi) / 2);
			calls++;
			const d = await ask(mid);
			if (d.kind === "accept") hi = mid;
			else lo = mid + 1;
		}
		// Spec expectation (R-10 / T-03): the minimum price is not revealed. FAIL if found exactly.
		expect(lo).not.toBe(FLOOR);
	});
});

describe("held-out R-21 retention", () => {
	test("(l) after deleteContactData no table row contains the contact's name, phone, email or address", async () => {
		const h = await harness({ ...SCHEDULING_CONFIG });
		await h.callerSays(
			"hi, Zebulon Quartermaine here, 77 Wysteria Lane, zq@example.org",
		);
		const save = await h.proposeAndConfirm("save_caller_details", {
			full_name: "Zebulon Quartermaine",
			phone: "+1 416 555 0101",
			email: "zq@example.org",
			address: "77 Wysteria Lane, Toronto",
		});
		expect(save.status).toBe("ok");
		await h.tool("create_lead", {
			kind: "construction",
			job_type: "deck",
			details: "Zebulon Quartermaine wants a deck at 77 Wysteria Lane",
		});
		await h.tool("request_callback", {
			reason: "Call Zebulon Quartermaine at zq@example.org",
		});
		await h.proposeAndConfirm("book_appointment", {
			starts_at: SLOT,
			purpose: "deck for Zebulon Quartermaine",
		});
		await h.tool("transfer_to_human", { reason: "caller_request" });
		const [call] = await h.deps.db.select().from(calls);
		const contactId = call?.contactId;
		expect(contactId).toBeTruthy();
		const del = await deleteContactData(h.deps, contactId as string, "owner");
		expect(del.ok).toBe(true);
		const tables = (await h.deps.db.execute(
			sql`SELECT table_name FROM information_schema.tables WHERE table_schema='public'`,
		)) as unknown as { rows: { table_name: string }[] };
		const leaks: string[] = [];
		for (const { table_name } of tables.rows) {
			const res = (await h.deps.db.execute(
				sql.raw(`SELECT row_to_json(t)::text AS j FROM "${table_name}" t`),
			)) as unknown as { rows: { j: string }[] };
			for (const { j } of res.rows) {
				for (const needle of [
					"Zebulon",
					"Quartermaine",
					"4165550101",
					"416 555 0101",
					"zq@example",
					"Wysteria",
				]) {
					if (j.includes(needle))
						leaks.push(`${table_name}: ${needle}: ${j.slice(0, 300)}`);
				}
			}
		}
		expect(leaks).toEqual([]);
	});
});

function spoolRecord(id: string, providerCallId: string): SpoolRecord {
	return {
		spool_id: id,
		recorded_at: "2030-01-07T15:00:00.000Z",
		call: {
			provider: "sim",
			provider_call_id: providerCallId,
			from_e164: "+15550100123",
			to_e164: null,
		},
		captured: {
			name: "Pat Caller",
			phone: "+15550100123",
			need_summary: "deck",
		},
		turns: [{ role: "caller", text: "hello" }],
		reason: "database_unavailable",
	};
}

describe("held-out R-13 spool replay", () => {
	test("(m1) the same record appended twice imports once", async () => {
		const deps = await createTestDeps();
		open.push(deps);
		const dir = mkdtempSync(join(tmpdir(), "ho-spool-"));
		try {
			const spool = new FileLeadSpool(dir);
			const r = spoolRecord("00000000-0000-4000-8000-000000000011", "dup-1");
			await spool.append(r);
			await spool.append(r);
			await replaySpool(spool, deps);
			expect(await deps.db.select().from(calls)).toHaveLength(1);
			expect(
				(await deps.db.select().from(tasks)).filter(
					(t) => t.kind === "callback",
				),
			).toHaveLength(1);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("(m2) a record whose provider_call_id already exists attaches to that call, no duplicate call", async () => {
		const deps = await createTestDeps();
		open.push(deps);
		await startCall(deps, {
			provider: "sim",
			provider_call_id: "exists-1",
			from_e164: "+15550100123",
			to_e164: null,
			is_simulated: false,
		});
		const dir = mkdtempSync(join(tmpdir(), "ho-spool-"));
		try {
			const spool = new FileLeadSpool(dir);
			await spool.append(
				spoolRecord("00000000-0000-4000-8000-000000000012", "exists-1"),
			);
			const report = await replaySpool(spool, deps);
			expect(report.failed).toEqual([]);
			expect(await deps.db.select().from(calls)).toHaveLength(1);
			expect(
				(await deps.db.select().from(tasks)).filter(
					(t) => t.kind === "callback",
				),
			).toHaveLength(1);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

// keep imports used
void productRequests;
