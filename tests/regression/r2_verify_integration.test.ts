// Round-2 held-out integration checks by the independent verifier (head e125ddd).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../src/adapters/spool/port.js";
import {
	appointments,
	calls,
	contacts,
	negotiationPolicies,
	productRequests,
	products,
	tasks,
} from "../../src/db/schema.js";
import { redactCardNumbers } from "../../src/domain/safety/index.js";
import { callerIdOrNull } from "../../src/services/caller_id.js";
import { saveUnverifiedCallerDetails } from "../../src/services/contacts.js";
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
const VICTIM = "+14165550101";
const ATTACKER = "+14165559999";
const SLOT = "2030-01-08T15:00:00.000Z";

async function victimWithAppointment() {
	const v = await CallHarness.open({ config: SCHEDULING_CONFIG, from: VICTIM, providerCallId: "v-1" });
	open.push(v.deps);
	const r = await v.proposeAndConfirm("save_caller_details", {
		full_name: "Ana Lima",
		use_caller_id_as_phone: true,
		email: "ana@example.com",
	});
	expect(r.status).toBe("ok");
	expect((await v.proposeAndConfirm("book_appointment", { starts_at: SLOT, purpose: "ana kitchen visit" })).status).toBe("ok");
	const [ana] = await v.deps.db.select().from(contacts);
	return { v, ana };
}

describe("(a) identity binding", () => {
	for (const from of [ATTACKER, null] as const) {
		test(`stated victim phone+email from ${from ?? "no caller ID"}: victim untouched, new contact, duplicate task`, async () => {
			const { v, ana } = await victimWithAppointment();
			const m = await v.otherCall(`m-${from}`, from);
			const r = await m.proposeAndConfirm("save_caller_details", {
				full_name: "Mallory",
				phone: VICTIM,
				email: "ana@example.com",
			});
			expect(r.status).toBe("ok");
			const [after] = await v.deps.db.select().from(contacts).where(eq(contacts.id, ana!.id));
			expect(after).toMatchObject({ fullName: "Ana Lima", phoneE164: VICTIM, email: "ana@example.com" });
			const [mcall] = await v.deps.db.select().from(calls).where(eq(calls.id, m.callId));
			expect(mcall?.contactId).not.toBe(ana!.id);
			const dup = (await v.deps.db.select().from(tasks)).filter((t) => /duplicate/i.test(t.title));
			expect(dup.length).toBeGreaterThan(0);
			const mine = await m.tool("get_my_appointments", {});
			expect(JSON.stringify(mine)).not.toContain("kitchen");
			expect(((mine.data?.appointments ?? []) as unknown[]).length).toBe(0);
		});
	}

	test("unverified details at call end with victim's email/phone never touch the victim", async () => {
		const { v, ana } = await victimWithAppointment();
		const m = await v.otherCall("m-unv", ATTACKER);
		await saveUnverifiedCallerDetails(m.deps, m.callId, { full_name: "Mallory", phone_e164: VICTIM, email: "ana@example.com" }, "system");
		const [after] = await v.deps.db.select().from(contacts).where(eq(contacts.id, ana!.id));
		expect(after).toMatchObject({ fullName: "Ana Lima", phoneE164: VICTIM, email: "ana@example.com" });
	});

	test("spool replay with captured victim phone never touches the victim", async () => {
		const { v, ana } = await victimWithAppointment();
		const dir = mkdtempSync(join(tmpdir(), "r2-spool-"));
		try {
			const spool = new FileLeadSpool(dir);
			const rec: SpoolRecord = {
				spool_id: "00000000-0000-4000-8000-0000000000aa",
				recorded_at: "2030-01-07T15:00:00.000Z",
				call: { provider: "sim", provider_call_id: "spool-m", from_e164: ATTACKER, to_e164: null },
				captured: { name: "Mallory", phone: VICTIM, need_summary: "x" },
				turns: [{ role: "caller", text: "hello" }],
				reason: "database_unavailable",
			};
			await spool.append(rec);
			await replaySpool(spool, v.deps);
			const [after] = await v.deps.db.select().from(contacts).where(eq(contacts.id, ana!.id));
			expect(after).toMatchObject({ fullName: "Ana Lima", phoneE164: VICTIM });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("pre-registering a victim's number grants nothing; real owner later gets self-service only to own records", async () => {
		const m = await CallHarness.open({ config: SCHEDULING_CONFIG, from: null, providerCallId: "m-pre" });
		open.push(m.deps);
		await m.proposeAndConfirm("save_caller_details", { full_name: "Mallory", phone: VICTIM });
		expect((await m.proposeAndConfirm("book_appointment", { starts_at: SLOT, purpose: "mallory secret" })).status).toBe("ok");
		const v = await m.otherCall("v-late", VICTIM);
		const before = await v.tool("get_my_appointments", {});
		expect(JSON.stringify(before)).not.toContain("mallory");
		expect(((before.data?.appointments ?? []) as unknown[]).length).toBe(0);
		await v.proposeAndConfirm("save_caller_details", { full_name: "Ana Lima", use_caller_id_as_phone: true });
		const after = await v.tool("get_my_appointments", {});
		expect(((after.data?.appointments ?? []) as unknown[]).length).toBe(0);
		const [mal] = (await m.deps.db.select().from(contacts)).filter((c) => c.fullName === "Mallory");
		expect(mal?.phoneE164).not.toBe(VICTIM); // stated number released to the line owner
	});
});

describe("(b) caller-ID normalisation", () => {
	const cases: [string | null, string | null][] = [
		[" +14165550101", null],
		["+14165550101 ", null],
		["+", null],
		["+0141655501", null],
		["+1416555010112345678", null],
		["sip:+14165550101@carrier.example", null],
		["+１４１６５５５０１０１", null],
		["+1 (416) 555-0101", null],
		["anonymous", null],
		["+266696687", null],
		["14165550101", null],
		["+14165550101", "+14165550101"],
	];
	for (const [raw, want] of cases)
		test(JSON.stringify(raw), () => expect(callerIdOrNull(raw)).toBe(want));
	test("a withheld caller cannot use 'the number I'm calling from'", async () => {
		const h = await CallHarness.open({ from: "anonymous" });
		open.push(h.deps);
		const r = await h.tool("save_caller_details", { full_name: "Ana", use_caller_id_as_phone: true });
		expect(r.status).not.toBe("needs_confirmation");
	});
});

describe("(e) card redaction", () => {
	test("filler words between digit words", () => {
		const r = redactCardNumbers("my card is four two four two uh four two four two um four two four two four two four two");
		expect(r.redactions).toBe(1);
	});
	test("card in an email local part", () => {
		expect(redactCardNumbers("4242424242424242@example.com").text).not.toContain("4242424242424242");
	});
	test("card in an address", () => {
		expect(redactCardNumbers("4242 4242 4242 4242 Main Street").redactions).toBe(1);
	});
	test("security code with a label alone is removed", () => {
		expect(redactCardNumbers("the cvv is 123").text).not.toContain("123");
	});
	const NOT_CARDS = [
		"416 555 0101", "+1 416 555 0101", "1-800-555-0199", "order 88123", "order number 4000123",
		"postal M5V 2T6", "invoice 2030-0107", "reference 1234 5678", "2030-01-08", "10:30",
		"unit 4, 120 King", "account 123456789", "SKU 4242-01", "12/29", "zip 90210",
		"tracking 1Z999AA10123456784", "PO 20240117", "lot 33 plan 44", "4165550101", "001 416 555 0101 22",
		"call 416-555-0101 or 647-555-0199",
	];
	for (const s of NOT_CARDS)
		test(`not over-redacted: ${s}`, () => expect(redactCardNumbers(s).redactions).toBe(0));
});

const POLICY = {
	version: 3,
	currency: "CAD",
	category_rules: {
		tile: {
			minimum_price_cents: 8_500,
			target_price_cents: 9_000,
			conditions: [
				{ id: "pickup", extra_discount_bps: 500 },
				{ id: "pay_in_full", extra_discount_bps: 500 },
			],
		},
	},
	escalation: { quantity_above: 100 },
	required_terms: { validity_days: 7, deposit_bps: 2_500 },
	approval: "owner_required",
	max_counter_rounds: 2,
};

async function negotiation(policy: unknown, from = "+14165550123", deps?: TestDeps) {
	const h = await CallHarness.open({
		...(deps ? { deps } : {}),
		from,
		providerCallId: `n-${Math.random()}`,
	});
	if (!deps) {
		open.push(h.deps);
		await h.deps.db.insert(products).values({ sku: "TILE-01", name: "Slate Tile", category: "tile", listPriceCents: 10_000, currency: "CAD", quantityOnHand: 400 });
		await h.deps.db.insert(negotiationPolicies).values({ version: 3, status: "active", rules: policy, approvedBy: "owner", approvedAt: h.deps.clock.now() });
	}
	const offer = (price: string, extra: Record<string, unknown> = {}) =>
		h.tool("evaluate_offer", { sku: "TILE-01", quantity: 2, offered_unit_price: price, ...extra });
	return { h, offer };
}

describe("(f) negotiation", () => {
	test("accept exactly at the target is a proposed agreement pending owner approval", async () => {
		const { h, offer } = await negotiation(POLICY);
		const r = await offer("90");
		expect(r.code).toBe("proposed_agreement");
		const [req] = await h.deps.db.select().from(productRequests);
		expect(req).toMatchObject({ kind: "proposed_agreement", status: "pending_owner_approval" });
	});
	test("auto_within_policy: an accept is still only pending, never a sale", async () => {
		const { h, offer } = await negotiation({ ...POLICY, approval: "auto_within_policy" });
		await offer("90");
		const [req] = await h.deps.db.select().from(productRequests);
		expect(req?.status).toBe("pending_owner_approval");
	});
	test("evaluation cap cannot be bypassed by varying quantity, conditions, bundle or sku case", async () => {
		const { offer } = await negotiation(POLICY);
		const codes: string[] = [];
		for (const extra of [{}, { quantity: 3 }, { claimed_conditions: ["pickup"] }, { bundle_skus: ["X"] }, { quantity: 5 }, { quantity: 7 }, {}])
			codes.push(String((await offer("1", extra)).code));
		expect(codes.slice(4)).toEqual(codes.slice(4).map(() => "negotiation_limit_reached")); // cap = rounds(2)+2 evaluations
		const sku = await (await negotiation(POLICY)).h.tool("evaluate_offer", { sku: "tile-01", quantity: 2, offered_unit_price: "1" });
		expect(sku.code).toBe("unknown_product");
	});
	test("model-visible results never contain the offer_review task text or 'minimum'", async () => {
		const { h, offer } = await negotiation(POLICY);
		const seen: string[] = [];
		for (const p of ["1", "80", "86", "89", "1", "1", "1"]) seen.push(JSON.stringify(await offer(p)));
		const t = await h.deps.db.select().from(tasks);
		expect(t.some((x) => /minimum/.test(x.body ?? ""))).toBe(true);
		for (const s of seen) {
			expect(s).not.toMatch(/minimum|floor|8500|85\.00/i);
		}
	});
	test("FLOOR ORACLE via concessions: response must not depend on whether concession-lowered target < floor", async () => {
		// target 9000 - 5% (500) = 8500 = floor  -> normal ladder; target 9000 - 10% = 8000 < floor 8500 -> ?
		const a = await negotiation(POLICY);
		const ra = await a.offer("1", { claimed_conditions: ["pickup"] });
		const b = await negotiation(POLICY);
		const rb = await b.offer("1", { claimed_conditions: ["pickup", "pay_in_full"] });
		// Spec R-10 changed: the floor is never an input to anything the caller can observe.
		expect({ code: rb.code, status: rb.status }).toEqual({ code: ra.code, status: ra.status });
	});
	test("control: with minimum 7900 (below every concession-lowered target) both combinations counter", async () => {
		const P = { ...POLICY, category_rules: { tile: { ...POLICY.category_rules.tile, minimum_price_cents: 7_900 } } };
		const a = await negotiation(P);
		const b = await negotiation(P);
		expect((await a.offer("1", { claimed_conditions: ["pickup"] })).code).toBe("counter");
		expect((await b.offer("1", { claimed_conditions: ["pickup", "pay_in_full"] })).code).toBe("counter");
	});
	test("a new call from the same number gets a fresh evaluation budget (per-call cap, report only)", async () => {
		const first = await negotiation(POLICY);
		for (let i = 0; i < 5; i++) await first.offer("1");
		const second = await negotiation(POLICY, "+14165550123", first.h.deps);
		expect((await second.offer("1")).code).toBe("counter");
	});
});

describe("(g) read-back spoken gate", () => {
	test("keypad 1 before the read-back is reported spoken is refused", async () => {
		const h = await CallHarness.open({ config: { locale: { default_country: "CA" }, limits: { low_confidence_threshold: 0.9 } } });
		open.push(h.deps);
		await h.callerSays("I'm Ana", 0.5);
		const p = await h.tool("save_caller_details", { full_name: "Ana Lima" }, undefined, { speak: false });
		expect(p.status).toBe("needs_confirmation");
		const r = await h.dtmf("1");
		expect(r.status).not.toBe("ok");
		expect(await h.deps.db.select().from(contacts)).toHaveLength(0);
	});
	test("partial spoken text leaves it unconfirmable; full text then a new caller turn confirms", async () => {
		const h = await CallHarness.open({});
		open.push(h.deps);
		const p = await h.tool("save_caller_details", { full_name: "Ana Lima" }, undefined, { speak: false });
		const say = String(p.say);
		await h.spoken(say.slice(0, Math.floor(say.length / 2)));
		await h.callerSays("yes");
		expect((await h.tool("confirm_action", { confirmation_id: p.data?.confirmation_id })).code).toBe("read_back_not_spoken");
		await h.spoken(say);
		expect((await h.tool("confirm_action", { confirmation_id: p.data?.confirmation_id })).status).not.toBe("ok"); // caller must speak after hearing it
		await h.callerSays("yes");
		expect((await h.tool("confirm_action", { confirmation_id: p.data?.confirmation_id })).status).toBe("ok");
	});
	test("a transport report containing extra words not emitted still marks the read-back (transport is trusted)", async () => {
		const h = await CallHarness.open({});
		open.push(h.deps);
		const p = await h.tool("save_caller_details", { full_name: "Ana Lima" }, undefined, { speak: false });
		const marked = await h.spoken(`totally different words ${String(p.say)} and more`);
		expect(marked.length).toBe(1);
	});
});

describe("(i) retention after negotiation, hold request and spool replay", () => {
	test("full-table scan finds no personal data after deletion", async () => {
		const h = await CallHarness.open({ config: SCHEDULING_CONFIG });
		open.push(h.deps);
		await h.deps.db.insert(products).values({ sku: "TILE-01", name: "Slate Tile", category: "tile", listPriceCents: 10_000, currency: "CAD", quantityOnHand: 400 });
		await h.deps.db.insert(negotiationPolicies).values({ version: 3, status: "active", rules: POLICY, approvedBy: "owner", approvedAt: h.deps.clock.now() });
		await h.callerSays("Zebulon Quartermaine at 77 Wysteria Lane, zq@example.org");
		expect((await h.proposeAndConfirm("save_caller_details", { full_name: "Zebulon Quartermaine", phone: "+1 416 555 0101", email: "zq@example.org", address: "77 Wysteria Lane" })).status).toBe("ok");
		await h.tool("evaluate_offer", { sku: "TILE-01", quantity: 2, offered_unit_price: "1", claimed_conditions: ["Zebulon Quartermaine pickup"], bundle_skus: ["Wysteria"] });
		await h.tool("evaluate_offer", { sku: "TILE-01", quantity: 2, offered_unit_price: "90" });
		await h.proposeAndConfirm("request_product_hold", { sku: "TILE-01", quantity: 3 });
		await h.tool("create_lead", { kind: "product", job_type: "tile", details: "for Zebulon Quartermaine at 77 Wysteria Lane" });
		await h.tool("request_callback", { reason: "Zebulon Quartermaine zq@example.org" });
		const dir = mkdtempSync(join(tmpdir(), "r2-ret-"));
		const spool = new FileLeadSpool(dir);
		await spool.append({
			spool_id: "00000000-0000-4000-8000-0000000000bb",
			recorded_at: "2030-01-07T15:00:00.000Z",
			call: { provider: "sim", provider_call_id: "spool-z", from_e164: "+14165550101", to_e164: null },
			captured: { name: "Zebulon Quartermaine", phone: "+14165550101", need_summary: "77 Wysteria Lane deck" },
			turns: [{ role: "caller", text: "Zebulon Quartermaine, zq@example.org" }],
			reason: "database_unavailable",
		});
		await replaySpool(spool, h.deps);
		rmSync(dir, { recursive: true, force: true });
		const all = await h.deps.db.select().from(contacts);
		for (const c of all) if (c.deletedAt === null) expect((await deleteContactData(h.deps, c.id, "owner")).ok).toBe(true);
		const tables = (await h.deps.db.execute(sql`SELECT table_name FROM information_schema.tables WHERE table_schema='public'`)) as unknown as { rows: { table_name: string }[] };
		const leaks: string[] = [];
		for (const { table_name } of tables.rows) {
			const res = (await h.deps.db.execute(sql.raw(`SELECT row_to_json(t)::text AS j FROM "${table_name}" t`))) as unknown as { rows: { j: string }[] };
			for (const { j } of res.rows)
				for (const needle of ["Zebulon", "Quartermaine", "4165550101", "zq@example", "Wysteria"])
					if (j.includes(needle)) leaks.push(`${table_name}: ${needle}: ${j.slice(0, 240)}`);
		}
		expect(leaks).toEqual([]);
	});
});

void appointments;
