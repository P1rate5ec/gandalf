// Lane leadintake (D-187, FL-401/FL-402): a lead says where it came from, and a lead-notification
// email becomes a lead for the customer named in it, never for the sender. Fictional mail only.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { GmailMessage } from "../../../src/adapters/google_gmail/port.js";
import { contacts, leads } from "../../../src/db/schema.js";
import { createFormatter } from "../../../src/http/admin/format.js";
import { leadsPage } from "../../../src/http/admin/view_lists.js";
import { startCall } from "../../../src/services/calls.js";
import { waitingDrafts } from "../../../src/services/connections/drafts.js";
import { switchConnection } from "../../../src/services/connections/records.js";
import { syncConnection } from "../../../src/services/connections/sync.js";
import { listLeadRows } from "../../../src/services/inspection.js";
import { upsertLeadForCall } from "../../../src/services/intake.js";
import {
	connectNow,
	type FakeWorld,
	fakeWorld,
} from "../connections/support.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	START,
	TEST_CARD,
	type TestDeps,
} from "../services/support.js";

let deps: TestDeps;
let w: FakeWorld;
beforeEach(async () => {
	deps = await createTestDeps({
		...SCHEDULING_CONFIG,
		business: { name: "Birchline Builders" },
		lead_intake: { senders: { website_form: ["forms@birchline.example"] } },
	});
	deps.clock.set(START);
	w = fakeWorld();
});
afterEach(async () => {
	await deps.close();
});

const GANDALF = "Label_1";
const mail = (
	id: string,
	from: string,
	subject: string,
	text: string,
): GmailMessage => ({
	id,
	thread_id: `t-${id}`,
	from,
	subject,
	message_id: `<${id}@mail.example.test>`,
	references: null,
	received_at: START,
	text,
});

const HOMESTARS_TEXT = [
	"You have a new lead on HomeStars!",
	"",
	"Name: Dana Whitfield",
	"Phone: (705) 555-0142",
	"Email: dana.whitfield@example.com",
	"Category: Deck building",
	"Location: 12 Maple Court, Barrie, ON L4N 2B7",
	"Project details: Replace a cedar deck.",
	"",
	"Reply to this lead in your HomeStars inbox.",
	"Questions? Phone: 1-800-555-0100",
].join("\n");

async function callLead(provider: string, id: string) {
	const { call } = await startCall(deps, {
		provider,
		provider_call_id: id,
		from_e164: null,
		to_e164: null,
		is_simulated: true,
	});
	const made = await upsertLeadForCall(deps, call.id, {
		kind: "general",
		details: "Wants a quote",
	});
	if (!made.ok) throw new Error("lead not made");
	return call.id;
}

describe("a lead made from a call or a chat says where it came from", () => {
	test("a phone call's lead is phone; a website chat's is website", async () => {
		await callLead("sim", "p1");
		await callLead("text_web_chat", "w1");
		const stored = await deps.db
			.select({ source: leads.source, callId: leads.callId })
			.from(leads);
		expect(stored.map((l) => l.source).sort()).toEqual(["phone", "website"]);
		const rows = await listLeadRows(deps);
		expect(rows.map((r) => r.source).sort()).toEqual(["phone", "website"]);
	});

	test("an older lead with no stored source is shown as phone when it has a call, unknown otherwise", async () => {
		const call_id = await callLead("sim", "p2");
		await deps.db.update(leads).set({ source: null });
		await deps.db.insert(leads).values({
			id: "00000000-0000-4000-8000-00000000a001",
			kind: "general",
			createdAt: START,
			updatedAt: START,
		});
		const rows = await listLeadRows(deps);
		expect(rows.find((r) => r.call_id === call_id)?.source).toBe("phone");
		expect(rows.find((r) => r.call_id === null)?.source).toBeNull();
	});
});

describe("Gmail: lead-notification emails (D-187)", () => {
	beforeEach(async () => {
		await connectNow(deps, w, "gmail", ["read_inquiries", "draft_replies"]);
		await switchConnection(deps, "gmail", true);
	});

	test("a HomeStars notification becomes a lead for the customer in it, with no reply to HomeStars", async () => {
		w.gmail.add(
			GANDALF,
			mail(
				"h1",
				"HomeStars <leads@homestars.com>",
				"New lead from Dana Whitfield",
				HOMESTARS_TEXT,
			),
		);
		const result = await syncConnection(deps, w.kit, "gmail");
		expect(result).toMatchObject({
			outcome: "ok",
			counts: { imported: 1, leads: 1, drafted: 0 },
		});
		const all = await deps.db.select().from(contacts);
		expect(all).toHaveLength(1);
		expect(all[0]).toMatchObject({
			fullName: "Dana Whitfield",
			email: "dana.whitfield@example.com",
			phoneE164: "+17055550142",
			phoneOwnership: "stated",
			emailVerifiedAt: null,
			phoneVerifiedAt: null,
		});
		const [lead] = await deps.db.select().from(leads);
		expect(lead).toMatchObject({
			contactId: all[0]?.id,
			source: "homestars",
			jobType: "Deck building",
			locationText: "12 Maple Court, Barrie, ON L4N 2B7",
			isVerified: false,
		});
		expect(lead?.details).toContain("From HomeStars (email).");
		expect(lead?.details).toContain("Replace a cedar deck.");
		expect(await waitingDrafts(deps)).toEqual([]);
		const [row] = await listLeadRows(deps);
		expect(row?.source).toBe("homestars");
		// The CRM's leads page names it.
		const page = leadsPage(
			await listLeadRows(deps),
			createFormatter(deps.config, deps.clock),
		).toString();
		expect(page).toContain("<th");
		expect(page).toContain("Source");
		expect(page).toContain("HomeStars");
	});

	test("the same words from a sender that is not HomeStars are an ordinary email, from that sender", async () => {
		w.gmail.add(
			GANDALF,
			mail(
				"s1",
				"Leads <leads@homestars.com.example.net>",
				"New lead from Dana Whitfield",
				HOMESTARS_TEXT,
			),
		);
		await syncConnection(deps, w.kit, "gmail");
		const [contact] = await deps.db.select().from(contacts);
		expect(contact?.email).toBe("leads@homestars.com.example.net");
		expect(contact?.phoneE164).toBeNull();
		const [lead] = await deps.db.select().from(leads);
		expect(lead?.source).toBe("email");
	});

	test("the website form counts only from its configured sender; a missing field stays unknown; card numbers never kept", async () => {
		w.gmail.add(
			GANDALF,
			mail(
				"f1",
				"forms@birchline.example",
				"Website enquiry",
				[
					"Name: Priya Ramsden",
					"Phone:",
					`${TEST_CARD}`,
					"How can we help?",
					"New basement stairs.",
				].join("\n"),
			),
		);
		await syncConnection(deps, w.kit, "gmail");
		const [contact] = await deps.db.select().from(contacts);
		expect(contact).toMatchObject({
			fullName: "Priya Ramsden",
			email: null,
			phoneE164: null,
			phoneRaw: null,
		});
		const [lead] = await deps.db.select().from(leads);
		expect(lead).toMatchObject({
			source: "website_form",
			jobType: null,
			locationText: null,
		});
		expect(JSON.stringify([contact, lead])).not.toContain("4111");
	});

	test("a second notification for a known customer adds a lead to the same contact", async () => {
		w.gmail.add(
			GANDALF,
			mail("h2", "leads@homestars.com", "New lead", HOMESTARS_TEXT),
		);
		w.gmail.add(
			GANDALF,
			mail("h3", "leads@homestars.com", "New lead", HOMESTARS_TEXT),
		);
		await syncConnection(deps, w.kit, "gmail");
		expect(await deps.db.select().from(contacts)).toHaveLength(1);
		expect(await deps.db.select().from(leads)).toHaveLength(2);
	});
});
