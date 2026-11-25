// A caller whose stated number another record already holds can still book or file a request in
// one pass, on a record of their own. The other record is not attached, changed or disclosed.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	appointments,
	contacts,
	leads,
	outboundMessages,
	productRequests,
	products,
	tasks,
} from "../../../src/db/schema.js";
import { SCHEDULING_CONFIG } from "../services/support.js";
import { CallHarness } from "./harness.js";

const ON_FILE = "00000000-0000-4000-8000-0000000000c1";
const NUMBER = "+14165550188";
const SLOT = "2030-01-08T15:00:00.000Z";
let h: CallHarness;
beforeEach(async () => {
	h = await CallHarness.open({
		config: { ...SCHEDULING_CONFIG, messaging: { enabled: true } },
		from: null,
	});
	await h.deps.db.insert(contacts).values({
		id: ON_FILE,
		fullName: "Somebody Else",
		phoneE164: NUMBER,
		phoneOwnership: "stated",
		phoneVerifiedAt: h.deps.clock.now(),
	});
});
afterEach(() => h.deps.close());

const details = { full_name: "Dana Fischer", phone: "416 555 0188" };

describe.each([
	["withheld", null],
	["another line", "+14165550177"],
])("caller ID %s", (_name, from) => {
	test("the visit is booked against a separate record for the team to merge", async () => {
		const call = await h.otherCall("call-2", from);
		const saved = await call.proposeAndConfirm("save_caller_details", details);
		expect(saved.status).toBe("ok");
		const booked = await call.proposeAndConfirm("book_appointment", {
			starts_at: SLOT,
			purpose: "deck estimate",
		});
		expect(booked).toMatchObject({
			status: "ok",
			speak: expect.stringMatching(/^You're booked for Tuesday/),
		});
		expect(JSON.stringify([saved, booked])).not.toMatch(
			/Somebody|already|duplicate|00000000c1/,
		);
		const [visit] = await h.deps.db.select().from(appointments);
		expect(visit?.contactId).not.toBe(ON_FILE);
		const [own] = await h.deps.db
			.select()
			.from(contacts)
			.where(eq(contacts.id, visit?.contactId ?? ""));
		expect(own).toMatchObject({
			fullName: "Dana Fischer",
			phoneE164: null,
			phoneRaw: NUMBER,
			phoneVerifiedAt: null,
		});
		const [other] = await h.deps.db
			.select()
			.from(contacts)
			.where(eq(contacts.id, ON_FILE));
		expect(other).toMatchObject({
			fullName: "Somebody Else",
			phoneE164: NUMBER,
		});
		const review = (await h.deps.db.select().from(tasks)).find(
			(t) => t.kind === "review_unverified",
		);
		expect(review?.body).toContain(ON_FILE);
		expect(review?.contactId).toBe(own?.id);
	});
	test("a message, a callback and a hold are taken too; nothing is ever sent to that number", async () => {
		await h.deps.db.insert(products).values({
			id: "00000000-0000-4000-8000-0000000000d1",
			sku: "P-1",
			name: "Cedar board",
		});
		const call = await h.otherCall("call-2", from);
		await call.proposeAndConfirm("save_caller_details", details);
		expect(
			await call.tool("request_callback", { reason: "deck" }),
		).toMatchObject({ code: "callback_requested" });
		expect(
			await call.tool("record_request", {
				kind: "other_message",
				urgency: "normal",
				reference: "none",
				summary: "hello",
			}),
		).toMatchObject({ data: { contact_confirmed: true } });
		expect(
			await call.proposeAndConfirm("request_product_hold", {
				sku: "P-1",
				quantity: 2,
			}),
		).toMatchObject({ code: "hold_requested" });
		expect(await h.deps.db.select().from(productRequests)).toHaveLength(1);
		const note = await call.tool("request_confirmation_message", {
			channel: "sms",
		});
		expect(note).toMatchObject({ code: "no_message_address" });
		expect(JSON.stringify(note.data)).toContain(
			"Do not ask for the number again",
		);
		expect(await h.deps.db.select().from(outboundMessages)).toEqual([]);
		// Who they are is not proven by it.
		for (const lead of await h.deps.db.select().from(leads))
			expect(lead.isVerified).toBe(false);
	});
});

test("a number nobody read back opens nothing, and the refusal says what to do", async () => {
	const call = await h.otherCall("call-3", null);
	await call.tool("save_caller_details", details);
	const no = await call.tool("book_appointment", {
		starts_at: SLOT,
		purpose: "deck",
	});
	expect(no).toMatchObject({ code: "needs_contact_details" });
	expect(JSON.stringify(no.data)).toContain("request_callback");
});
