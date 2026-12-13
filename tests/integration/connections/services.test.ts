import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { GmailMessage } from "../../../src/adapters/google_gmail/port.js";
import { makePkce, makeState } from "../../../src/adapters/oauth/pkce.js";
import {
	appointments,
	auditEvents,
	connectionBusy,
	connectionDrafts,
	connectionInvoices,
	connections as connectionsTable,
	contacts,
	inboundMessages,
	leads,
	messageOptOuts,
	tasks,
} from "../../../src/db/schema.js";
import { findSlots } from "../../../src/services/booking.js";
import { connect } from "../../../src/services/connections/connect.js";
import { disconnectConnection } from "../../../src/services/connections/disconnect.js";
import {
	decideDraft,
	waitingDrafts,
} from "../../../src/services/connections/drafts.js";
import {
	connectionRow,
	setSettings,
	setUses,
	switchConnection,
} from "../../../src/services/connections/records.js";
import { syncConnection } from "../../../src/services/connections/sync.js";
import { withToken } from "../../../src/services/connections/tokens.js";
import {
	connectionViews,
	quickBooksInvoices,
} from "../../../src/services/connections/views.js";
import { previewContactDeletion } from "../../../src/services/inspection.js";
import { deleteContactData } from "../../../src/services/retention.js";
import { purgeExpiredPersonalData } from "../../../src/services/retention_age.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	START,
	TEST_CARD,
	type TestDeps,
} from "../services/support.js";
import {
	browser,
	connectNow,
	type FakeWorld,
	fakeWorld,
	random,
} from "./support.js";

let deps: TestDeps;
let w: FakeWorld;
beforeEach(async () => {
	deps = await createTestDeps({
		...SCHEDULING_CONFIG,
		business: { name: "Birchline Builders" },
	});
	deps.clock.set(START);
	w = fakeWorld();
});
afterEach(async () => {
	await deps.close();
});

/** The fake Gmail's label named "Gandalf" (src/adapters/google_gmail/fake.ts). */
const GANDALF = "Label_1";

const inquiry = (
	id: string,
	from: string,
	text: string,
	at = START,
): GmailMessage => ({
	id,
	thread_id: `t-${id}`,
	from,
	subject: "New deck",
	message_id: `<${id}@mail.example.test>`,
	references: null,
	received_at: at,
	text,
});

describe("connecting (PKCE, state, loopback) leaves it OFF", () => {
	test("Gmail: asks exactly the picked scopes with S256, stores the grant, records connected and off", async () => {
		const done = await connectNow(deps, w, "gmail", ["read_inquiries"]);
		expect(done.ok).toBe(true);
		const asked = w.google.asked.at(-1);
		expect(asked?.scopes).toEqual([
			"https://www.googleapis.com/auth/gmail.readonly",
		]);
		expect(asked?.code_challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
		const row = await connectionRow(deps.db, "gmail");
		expect(row).toMatchObject({
			state: "connected",
			switched_on: false,
			account: "owner@example.test",
			uses: ["read_inquiries"],
		});
		// Review F-6 (D-161): the owner's "Gandalf" label, never the whole inbox by default.
		expect(row?.settings.gmail_label).toBe("Label_1");
		expect((await w.vault.read("gmail")).ok).toBe(true);
		const [view] = await connectionViews(deps);
		expect(view).toMatchObject({
			name: "gmail",
			state: "off",
			last_sync: "never",
		});
		// Off: a sync reads nothing.
		expect(await syncConnection(deps, w.kit, "gmail")).toMatchObject({
			outcome: "skipped",
		});
		// Connecting looked at the account and the label names (F-6); the sync read nothing more.
		expect(w.gmail.calls).toEqual(["profile", "labels"]);
	});

	test("a code exchanged with another verifier is refused (PKCE), and nothing is stored", async () => {
		const b = browser(w, "google");
		const pkce = makePkce(random);
		const other = makePkce(random);
		const done = await connect(deps, w.kit, {
			name: "gmail",
			uses: ["read_inquiries"],
			pkce: { verifier: other.verifier, challenge: pkce.challenge },
			state: makeState(random),
			start_loopback: b.start,
			show: b.show,
		});
		expect(done).toEqual({
			ok: false,
			code: "exchange_failed",
			detail: "invalid_grant",
		});
		expect((await w.vault.read("gmail")).ok).toBe(false);
		expect(await connectionRow(deps.db, "gmail")).toBeUndefined();
	});

	test("a no, a timeout, a missing client and unknown uses connect nothing", async () => {
		expect(
			await connectNow(deps, w, "gmail", ["read_inquiries"], { answer: "no" }),
		).toEqual({ ok: false, code: "denied" });
		expect(
			await connectNow(deps, w, "gmail", ["read_inquiries"], {
				answer: "none",
			}),
		).toEqual({ ok: false, code: "timeout" });
		expect(
			await connectNow(deps, w, "gmail", ["read_inquiries"], {
				answer: "wrong_state",
			}),
		).toEqual({ ok: false, code: "timeout" });
		expect(await connectNow(deps, w, "gmail", ["send_mail"])).toEqual({
			ok: false,
			code: "bad_uses",
			detail: "unknown_use",
		});
		w.clients.google = undefined;
		expect(await connectNow(deps, w, "gmail", ["read_inquiries"])).toEqual({
			ok: false,
			code: "not_set_up",
		});
		expect(await connectionRow(deps.db, "gmail")).toBeUndefined();
	});

	test("a scope unticked on the consent page leaves that use out", async () => {
		w.google.grantOnly = ["https://www.googleapis.com/auth/gmail.readonly"];
		const done = await connectNow(deps, w, "gmail", [
			"read_inquiries",
			"draft_replies",
		]);
		expect(done.ok && done.not_granted).toEqual(["draft_replies"]);
		expect((await connectionRow(deps.db, "gmail"))?.uses).toEqual([
			"read_inquiries",
		]);
		expect(
			await setUses(deps, "gmail", ["read_inquiries", "draft_replies"]),
		).toEqual({ ok: false, code: "not_granted", use: "draft_replies" });
	});

	test("QuickBooks: the redirect is localhost on the registered port, the company is kept", async () => {
		const b = browser(w, "intuit");
		const done = await connect(deps, w.kit, {
			name: "quickbooks",
			uses: ["read_invoices"],
			pkce: makePkce(random),
			state: makeState(random),
			start_loopback: b.start,
			show: b.show,
			environment: "sandbox",
			redirect_port: 8765,
		});
		expect(done.ok).toBe(true);
		expect(b.seen[0]).toMatchObject({ port: 8765, redirect_host: "localhost" });
		expect(await connectionRow(deps.db, "quickbooks")).toMatchObject({
			account: "Practice Company",
			settings: { realm_id: "9130", environment: "sandbox" },
		});
		expect(
			await connectNow(deps, w, "quickbooks", ["read_invoices"], {
				realm: null,
			}),
		).toEqual({ ok: false, code: "no_company" });
	});
});

describe("the switch and the uses", () => {
	test("on needs a connection and a use; off and an empty list stop everything", async () => {
		expect(await switchConnection(deps, "gmail", true)).toEqual({
			ok: false,
			code: "not_connected",
		});
		await connectNow(deps, w, "gmail", ["read_inquiries", "draft_replies"]);
		expect((await switchConnection(deps, "gmail", true)).ok).toBe(true);
		const narrowed = await setUses(deps, "gmail", []);
		expect(narrowed.ok && narrowed.row.switched_on).toBe(false);
		expect(await switchConnection(deps, "gmail", true)).toEqual({
			ok: false,
			code: "no_uses",
		});
	});
});

describe("Gmail: inquiries in, replies drafted for a yes, never sent", () => {
	beforeEach(async () => {
		await connectNow(deps, w, "gmail", ["read_inquiries", "draft_replies"]);
		await switchConnection(deps, "gmail", true);
	});

	test("a stranger's mail becomes a contact, a lead, an inbound email and a waiting reply; card numbers removed", async () => {
		w.gmail.add(
			GANDALF,
			inquiry(
				"m1",
				'"Jane Doe" <Jane@Example.test>',
				`Deck quote please. My card ${TEST_CARD}`,
			),
		);
		const result = await syncConnection(deps, w.kit, "gmail");
		expect(result).toMatchObject({
			outcome: "ok",
			counts: { imported: 1, leads: 1, drafted: 1, failed: 0 },
		});
		const [contact] = await deps.db.select().from(contacts);
		expect(contact).toMatchObject({
			fullName: "Jane Doe",
			email: "jane@example.test",
			emailVerifiedAt: null,
		});
		const [lead] = await deps.db.select().from(leads);
		expect(lead).toMatchObject({
			contactId: contact?.id,
			kind: "general",
			status: "new",
		});
		const [inbound] = await deps.db.select().from(inboundMessages);
		expect(inbound).toMatchObject({
			provider: "gmail",
			providerMessageId: "m1",
			contactId: contact?.id,
			channel: "email",
		});
		expect(inbound?.body).not.toContain("4111");
		expect(lead?.details).not.toContain("4111");
		const written = await deps.db.select().from(tasks);
		expect(written.length).toBe(1);
		const waiting = await waitingDrafts(deps);
		expect(waiting).toHaveLength(1);
		expect(waiting[0]?.payload).toContain("To: jane@example.test");
		expect(waiting[0]?.payload).toContain("It is not sent");
		// Reading and drafting called no draft and nothing else.
		expect(w.gmail.drafts).toEqual([]);
		expect(w.gmail.calls.filter((c) => c === "createDraft")).toEqual([]);
		// The second read imports nothing again.
		expect(await syncConnection(deps, w.kit, "gmail")).toMatchObject({
			counts: { imported: 0 },
		});
		expect(await deps.db.select().from(inboundMessages)).toHaveLength(1);
		const [view] = await connectionViews(deps);
		expect(view).toMatchObject({ state: "on", last_sync: "ok", waiting: 1 });
	});

	test("a known contact's mail joins their thread; a STOP is an opt-out and gets no reply", async () => {
		await deps.db.insert(contacts).values({
			id: "00000000-0000-4000-8000-0000000000c9",
			fullName: "Sam",
			email: "sam@example.test",
			createdAt: START,
			updatedAt: START,
		});
		w.gmail.add(GANDALF, inquiry("m2", "sam@example.test", "Any news?"));
		w.gmail.add(GANDALF, inquiry("m3", "stopper@example.test", "STOP"));
		await syncConnection(deps, w.kit, "gmail");
		expect(await deps.db.select().from(contacts)).toHaveLength(2);
		const inbound = await deps.db.select().from(inboundMessages);
		expect(inbound.find((m) => m.providerMessageId === "m2")?.contactId).toBe(
			"00000000-0000-4000-8000-0000000000c9",
		);
		expect(
			inbound.find((m) => m.providerMessageId === "m3")?.classification,
		).toBe("stop");
		const waiting = await waitingDrafts(deps);
		expect(waiting.map((d) => d.title)).toEqual(["Reply to Sam"]);
	});

	test("the owner's own mail and the picked label are respected", async () => {
		w.gmail.add(GANDALF, inquiry("m4", "owner@example.test", "note to self"));
		w.gmail.add("Label_2", inquiry("m5", "lee@example.test", "quote?"));
		await syncConnection(deps, w.kit, "gmail");
		expect(await deps.db.select().from(inboundMessages)).toHaveLength(0);
		await setSettings(deps, "gmail", { gmail_label: "Label_2" });
		await syncConnection(deps, w.kit, "gmail");
		expect(
			(await deps.db.select().from(inboundMessages)).map(
				(m) => m.providerMessageId,
			),
		).toEqual(["m5"]);
	});

	// Review F-6 (2026-12-13, D-161): newsletters, bank notices and suppliers in the inbox are not
	// inquiries; only the label the owner chose (by default one named "Gandalf") is read.
	test("the whole inbox is never read by default; without a Gandalf label nothing is read and he is told how", async () => {
		w.gmail.add("INBOX", inquiry("m6", "bank@example.test", "Your statement"));
		w.gmail.add(GANDALF, inquiry("m7", "kim@example.test", "fence quote"));
		await syncConnection(deps, w.kit, "gmail");
		expect(
			(await deps.db.select().from(inboundMessages)).map(
				(m) => m.providerMessageId,
			),
		).toEqual(["m7"]);
		// No label chosen and none named Gandalf: nothing is read, and the note says what to do.
		await deps.db
			.update(connectionsTable)
			.set({ settings: {} })
			.where(eq(connectionsTable.name, "gmail"));
		w.gmail.labelList = [{ id: "INBOX", name: "INBOX" }];
		w.gmail.add("INBOX", inquiry("m8", "promo@example.test", "Sale!"));
		const out = await syncConnection(deps, w.kit, "gmail");
		expect(out.outcome).toBe("ok");
		expect(out.note).toContain('label named "Gandalf"');
		expect(await deps.db.select().from(inboundMessages)).toHaveLength(1);
		// Made later, it is found and kept.
		w.gmail.labelList.push({ id: "Label_9", name: "gandalf" });
		w.gmail.add("Label_9", inquiry("m9", "ann@example.test", "roof"));
		await syncConnection(deps, w.kit, "gmail");
		expect((await connectionRow(deps.db, "gmail"))?.settings.gmail_label).toBe(
			"Label_9",
		);
		expect(await deps.db.select().from(inboundMessages)).toHaveLength(2);
	});

	// Review F-6, re-review N-4 (D-163): a STOP by email opts out at once only when the sender is
	// exactly one contact's stored address, compared in full without regard to letter case (the
	// stored one may be as typed). Any other sender, or an address two contacts share, is held for
	// the owner (stop_uncertain). A forged From is still possible: Gmail's SPF/DKIM verdicts are not
	// read (FL-224).
	test("a STOP from one contact's stored address (any letter case) is an opt-out; an address two contacts share is held for the owner", async () => {
		await deps.db.insert(contacts).values({
			id: "00000000-0000-4000-8000-0000000000d1",
			fullName: "Pat Mixed",
			email: "Pat.Mixed@Example.test",
			createdAt: START,
			updatedAt: START,
		});
		// An address two contacts hold (in different case): held for the owner.
		await deps.db.insert(contacts).values([
			{
				id: "00000000-0000-4000-8000-0000000000d2",
				fullName: "Duo One",
				email: "duo@example.test",
				createdAt: START,
				updatedAt: START,
			},
			{
				id: "00000000-0000-4000-8000-0000000000d3",
				fullName: "Duo Two",
				email: "Duo@Example.test",
				createdAt: START,
				updatedAt: START,
			},
		]);
		w.gmail.add(GANDALF, inquiry("s2", "DUO@example.test", "STOP"));
		await syncConnection(deps, w.kit, "gmail");
		const duo = (await deps.db.select().from(inboundMessages)).find(
			(m) => m.providerMessageId === "s2",
		);
		expect(duo?.classification).toBe("stop_uncertain");
		expect(await deps.db.select().from(messageOptOuts)).toEqual([]);
		const asked = await deps.db.select().from(tasks);
		expect(asked.map((t) => t.title)).toContain(
			"A STOP came from an address that is not exactly one on file",
		);
		// Pat's stored address, stored as typed in mixed case: an opt-out at once.
		w.gmail.add(GANDALF, inquiry("s3", "PAT.MIXED@example.test", "STOP"));
		await syncConnection(deps, w.kit, "gmail");
		const pat = (await deps.db.select().from(inboundMessages)).find(
			(m) => m.providerMessageId === "s3",
		);
		expect(pat?.classification).toBe("stop");
		expect(pat?.contactId).toBe("00000000-0000-4000-8000-0000000000d1");
		expect(await deps.db.select().from(messageOptOuts)).toHaveLength(1);
	});

	test("a yes to the exact words makes a Gmail draft (not a send); a changed hash, a no and a second answer do nothing", async () => {
		w.gmail.add(GANDALF, inquiry("m1", "jane@example.test", "deck"));
		await syncConnection(deps, w.kit, "gmail");
		const [draft] = await waitingDrafts(deps);
		if (draft === undefined) throw new Error("no draft");
		expect(
			await decideDraft(deps, w.kit, {
				id: draft.id,
				answer: "approve",
				shown_sha256: "0".repeat(64),
			}),
		).toEqual({ outcome: "changed" });
		expect(w.gmail.drafts).toEqual([]);
		const yes = await decideDraft(deps, w.kit, {
			id: draft.id,
			answer: "approve",
			shown_sha256: draft.payload_sha256,
		});
		expect(yes).toMatchObject({ outcome: "approved" });
		expect(w.gmail.drafts).toHaveLength(1);
		expect(w.gmail.drafts[0]).toMatchObject({
			to: "jane@example.test",
			subject: "Re: New deck",
			thread_id: "t-m1",
			in_reply_to: "<m1@mail.example.test>",
		});
		expect(
			await decideDraft(deps, w.kit, {
				id: draft.id,
				answer: "approve",
				shown_sha256: draft.payload_sha256,
			}),
		).toEqual({ outcome: "already_answered" });
		expect(w.gmail.drafts).toHaveLength(1);
		const [row] = await deps.db
			.select()
			.from(connectionDrafts)
			.where(eq(connectionDrafts.id, draft.id));
		expect(row).toMatchObject({ state: "done", resultRef: "r-1" });
	});

	test("a yes while drafting is off is refused; a no needs no connection", async () => {
		w.gmail.add(GANDALF, inquiry("m1", "jane@example.test", "deck"));
		w.gmail.add(GANDALF, inquiry("m2", "kim@example.test", "fence"));
		await syncConnection(deps, w.kit, "gmail");
		const [first, second] = await waitingDrafts(deps);
		if (first === undefined || second === undefined)
			throw new Error("no drafts");
		await switchConnection(deps, "gmail", false);
		// Turning it off withdrew what waited.
		expect(await waitingDrafts(deps)).toEqual([]);
		expect(
			await decideDraft(deps, w.kit, {
				id: first.id,
				answer: "approve",
				shown_sha256: first.payload_sha256,
			}),
		).toEqual({ outcome: "already_answered" });
		expect(w.gmail.drafts).toEqual([]);
	});

	test("a no is recorded and nothing is made", async () => {
		w.gmail.add(GANDALF, inquiry("m1", "jane@example.test", "deck"));
		await syncConnection(deps, w.kit, "gmail");
		const [draft] = await waitingDrafts(deps);
		if (draft === undefined) throw new Error("no draft");
		expect(
			await decideDraft(deps, undefined, {
				id: draft.id,
				answer: "decline",
				shown_sha256: draft.payload_sha256,
			}),
		).toEqual({ outcome: "declined" });
		expect(w.gmail.drafts).toEqual([]);
	});

	test("an expired access token is refreshed and kept; a refused refresh marks it needs-reconnect and off", async () => {
		const before = await w.vault.read("gmail");
		if (!before.ok) throw new Error("no grant");
		await w.vault.write("gmail", {
			...before.grant,
			access_expires_at: START.getTime() - 1,
		});
		w.gmail.add(GANDALF, inquiry("m1", "jane@example.test", "deck"));
		await syncConnection(deps, w.kit, "gmail");
		const after = await w.vault.read("gmail");
		expect(after.ok && after.grant.access_token).not.toBe(
			before.grant.access_token,
		);
		expect(after.ok && after.grant.access_expires_at).toBe(
			START.getTime() + 3_600_000,
		);
		// Google forgets the grant (the owner removed access): the next refresh is refused.
		w.google.live.clear();
		if (after.ok)
			await w.vault.write("gmail", { ...after.grant, access_expires_at: 0 });
		const failed = await syncConnection(deps, w.kit, "gmail");
		expect(failed.outcome).toBe("failed");
		expect(await connectionRow(deps.db, "gmail")).toMatchObject({
			state: "needs_reconnect",
			switched_on: false,
		});
		expect(await switchConnection(deps, "gmail", true)).toEqual({
			ok: false,
			code: "needs_reconnect",
		});
		const [view] = await connectionViews(deps);
		expect(view?.state).toBe("needs_reconnect");
	});

	test("an 'unauthorized' answer is tried once more with a fresh token", async () => {
		w.gmail.failNext = ["unauthorized"];
		w.gmail.add(GANDALF, inquiry("m1", "jane@example.test", "deck"));
		const result = await syncConnection(deps, w.kit, "gmail");
		expect(result.counts.imported).toBe(1);
		const listed = w.gmail.calls.filter((c) => c === "messageIds");
		expect(listed).toHaveLength(2);
	});

	test("disconnect revokes at Google, deletes the grant and what waits", async () => {
		w.gmail.add(GANDALF, inquiry("m1", "jane@example.test", "deck"));
		await syncConnection(deps, w.kit, "gmail");
		const grant = await w.vault.read("gmail");
		const out = await disconnectConnection(deps, w.kit, "gmail");
		expect(out).toMatchObject({ ok: true, revoked: "revoked" });
		expect(grant.ok && w.google.revoked).toEqual(
			grant.ok ? [grant.grant.refresh_token] : [],
		);
		expect((await w.vault.read("gmail")).ok).toBe(false);
		expect(await waitingDrafts(deps)).toEqual([]);
		expect(await connectionRow(deps.db, "gmail")).toMatchObject({
			state: "disconnected",
			switched_on: false,
			uses: [],
			granted_scopes: [],
			account: null,
		});
		const [view] = await connectionViews(deps);
		expect(view?.state).toBe("not_connected");
		expect(await disconnectConnection(deps, w.kit, "gmail")).toEqual({
			ok: false,
			code: "not_connected",
		});
	});

	// Review F-5 (2026-12-13, D-161): Google's revocation "removes all OAuth 2.0 scopes previously
	// granted to a project", so revoking Gmail's grant would end Calendar's too.
	test("disconnecting Gmail while Calendar is connected keeps the shared Google permission and says so; the last one revokes", async () => {
		await connectNow(deps, w, "calendar", ["busy_times"]);
		await switchConnection(deps, "calendar", true);
		const out = await disconnectConnection(deps, w.kit, "gmail");
		expect(out).toMatchObject({ ok: true, revoked: "shared_grant_kept" });
		expect(out.ok && out.note).toContain("Google Calendar");
		expect(out.ok && out.note).toContain("same Google permission");
		expect(w.google.revoked).toEqual([]);
		expect((await w.vault.read("gmail")).ok).toBe(false);
		expect(await connectionRow(deps.db, "gmail")).toMatchObject({
			state: "disconnected",
		});
		// Calendar goes on working.
		expect(await connectionRow(deps.db, "calendar")).toMatchObject({
			state: "connected",
			switched_on: true,
		});
		expect((await syncConnection(deps, w.kit, "calendar")).outcome).toBe("ok");
		const cal = await w.vault.read("calendar");
		const last = await disconnectConnection(deps, w.kit, "calendar");
		expect(last).toMatchObject({ ok: true, revoked: "revoked" });
		expect(cal.ok && w.google.revoked).toEqual(
			cal.ok ? [cal.grant.refresh_token] : [],
		);
	});

	// Re-review N-1 (2026-12-13, D-163): both Google disconnects at the same moment (the admin page
	// and the phone) must still end Google's permission once, with the last one to go.
	test("Gmail and Calendar disconnected at the same moment: exactly one of them revokes the Google permission", async () => {
		await connectNow(deps, w, "calendar", ["busy_times"]);
		await switchConnection(deps, "calendar", true);
		const gmailGrant = await w.vault.read("gmail");
		const calGrant = await w.vault.read("calendar");
		if (!gmailGrant.ok || !calGrant.ok) throw new Error("no grants");
		const [a, b] = await Promise.all([
			disconnectConnection(deps, w.kit, "gmail"),
			disconnectConnection(deps, w.kit, "calendar"),
		]);
		const outcomes = [a, b].map((o) => (o.ok ? o.revoked : o.code)).sort();
		expect(outcomes).toEqual(["revoked", "shared_grant_kept"]);
		expect(w.google.revoked).toHaveLength(1);
		expect([
			gmailGrant.grant.refresh_token,
			calGrant.grant.refresh_token,
		]).toContain(w.google.revoked[0]);
		expect((await w.vault.read("gmail")).ok).toBe(false);
		expect((await w.vault.read("calendar")).ok).toBe(false);
		expect(await connectionRow(deps.db, "gmail")).toMatchObject({
			state: "disconnected",
		});
		expect(await connectionRow(deps.db, "calendar")).toMatchObject({
			state: "disconnected",
		});
	});

	test("a sibling that needs reconnecting does not keep the Google permission: this one revokes", async () => {
		await connectNow(deps, w, "calendar", ["busy_times"]);
		await deps.db
			.update(connectionsTable)
			.set({ state: "needs_reconnect", switchedOn: false })
			.where(eq(connectionsTable.name, "calendar"));
		const gmailGrant = await w.vault.read("gmail");
		if (!gmailGrant.ok) throw new Error("no grant");
		const out = await disconnectConnection(deps, w.kit, "gmail");
		expect(out).toMatchObject({ ok: true, revoked: "revoked" });
		expect(w.google.revoked).toEqual([gmailGrant.grant.refresh_token]);
	});

	test("a connected sibling whose saved sign-in is gone does not keep the Google permission either", async () => {
		await connectNow(deps, w, "calendar", ["busy_times"]);
		await w.vault.remove("calendar");
		const gmailGrant = await w.vault.read("gmail");
		if (!gmailGrant.ok) throw new Error("no grant");
		const out = await disconnectConnection(deps, w.kit, "gmail");
		expect(out).toMatchObject({ ok: true, revoked: "revoked" });
		expect(w.google.revoked).toEqual([gmailGrant.grant.refresh_token]);
	});

	test("two programs that find the token expired at once refresh it once", async () => {
		const before = await w.vault.read("gmail");
		if (!before.ok) throw new Error("no grant");
		await w.vault.write("gmail", { ...before.grant, access_expires_at: 0 });
		let refreshes = 0;
		const refresh = w.google.refresh.bind(w.google);
		w.google.refresh = async (client, token) => {
			refreshes++;
			await new Promise((r) => setTimeout(r, 30));
			return refresh(client, token);
		};
		const seen: string[] = [];
		const call = () =>
			withToken(deps, w.kit, "gmail", async (token) => {
				seen.push(await token());
				return { ok: true as const, value: 1 };
			});
		const [a, b] = await Promise.all([call(), call()]);
		expect(a.ok && b.ok).toBe(true);
		expect(refreshes).toBe(1);
		expect(seen[0]).toBe(seen[1]);
	});

	test("a disconnect while a refresh is under way waits for it, and no grant comes back after", async () => {
		const before = await w.vault.read("gmail");
		if (!before.ok) throw new Error("no grant");
		await w.vault.write("gmail", { ...before.grant, access_expires_at: 0 });
		let release: () => void = () => undefined;
		const held = new Promise<void>((r) => {
			release = r;
		});
		let started: () => void = () => undefined;
		const inRefresh = new Promise<void>((r) => {
			started = r;
		});
		const refresh = w.google.refresh.bind(w.google);
		w.google.refresh = async (client, token) => {
			started();
			await held;
			return refresh(client, token);
		};
		const using = withToken(deps, w.kit, "gmail", async (token) => {
			await token();
			return { ok: true as const, value: 1 };
		});
		await inRefresh;
		const gone = disconnectConnection(deps, w.kit, "gmail");
		await new Promise((r) => setTimeout(r, 20));
		release();
		const [used, out] = await Promise.all([using, gone]);
		expect(used.ok).toBe(true);
		expect(out).toMatchObject({ ok: true, revoked: "revoked" });
		expect((await w.vault.read("gmail")).ok).toBe(false);
		// A refresh that starts after the disconnect finds nothing and writes nothing.
		const after = await withToken(deps, w.kit, "gmail", async (token) => {
			await token();
			return { ok: true as const, value: 1 };
		});
		expect(after).toEqual({ ok: false, code: "no_grant" });
		expect((await w.vault.read("gmail")).ok).toBe(false);
	});

	test("a refresh never writes a grant back for a connection that is no longer connected", async () => {
		const before = await w.vault.read("gmail");
		if (!before.ok) throw new Error("no grant");
		await w.vault.write("gmail", { ...before.grant, access_expires_at: 0 });
		await deps.db
			.update(connectionsTable)
			.set({ state: "disconnected", switchedOn: false })
			.where(eq(connectionsTable.name, "gmail"));
		await w.vault.write("gmail", { ...before.grant, access_expires_at: 0 });
		const out = await withToken(deps, w.kit, "gmail", async (token) => {
			await token();
			return { ok: true as const, value: 1 };
		});
		expect(out).toEqual({ ok: false, code: "no_grant" });
		const kept = await w.vault.read("gmail");
		expect(kept.ok && kept.grant.access_expires_at).toBe(0);
	});

	test("disconnect when Google cannot be reached still deletes here, and says where to finish", async () => {
		w.google.unreachable = true;
		const out = await disconnectConnection(deps, w.kit, "gmail");
		expect(out).toMatchObject({ ok: true, revoked: "failed" });
		expect(out.ok && out.note).toContain("myaccount.google.com/permissions");
		expect((await w.vault.read("gmail")).ok).toBe(false);
		expect(await disconnectConnection(deps, undefined, "calendar")).toEqual({
			ok: false,
			code: "not_connected",
		});
	});
});

describe("Calendar: busy times feed booking; visits added after a yes", () => {
	const CONTACT = "00000000-0000-4000-8000-0000000000c1";
	beforeEach(async () => {
		await connectNow(deps, w, "calendar", ["busy_times", "write_visits"]);
		await switchConnection(deps, "calendar", true);
	});

	test("a busy hour on the picked calendar is no longer offered; turning it off frees it", async () => {
		const first = await findSlots(deps, { limit: 3 });
		if (first.status !== "ok") throw new Error("booking off");
		const slot = first.slots[0];
		if (slot === undefined) throw new Error("no slot");
		w.calendar.blocks.set("primary-cal", [
			{ starts_at: slot.starts_at, ends_at: slot.ends_at },
		]);
		// A calendar that was not picked is never read.
		w.calendar.blocks.set("family-cal", [
			{
				starts_at: new Date(slot.ends_at),
				ends_at: new Date(slot.ends_at.getTime() + 3_600_000),
			},
		]);
		expect(await syncConnection(deps, w.kit, "calendar")).toMatchObject({
			outcome: "ok",
			counts: { busy: 1 },
		});
		const after = await findSlots(deps, { limit: 3 });
		if (after.status !== "ok") throw new Error("booking off");
		expect(after.slots.map((s) => s.starts_at.getTime())).not.toContain(
			slot.starts_at.getTime(),
		);
		expect(after.slots[0]?.starts_at.getTime()).toBe(slot.ends_at.getTime());
		await switchConnection(deps, "calendar", false);
		expect(await deps.db.select().from(connectionBusy)).toEqual([]);
		const freed = await findSlots(deps, { limit: 3 });
		expect(freed.status === "ok" && freed.slots[0]?.starts_at.getTime()).toBe(
			slot.starts_at.getTime(),
		);
	});

	test("a booked visit waits for a yes, then is written once to the picked calendar; a moved visit is not", async () => {
		await deps.db.insert(contacts).values({
			id: CONTACT,
			fullName: "Jane Doe",
			createdAt: START,
			updatedAt: START,
		});
		const starts = new Date(START.getTime() + 2 * 86_400_000);
		const ends = new Date(starts.getTime() + 3_600_000);
		await deps.db.insert(appointments).values({
			id: "00000000-0000-4000-8000-0000000000f1",
			contactId: CONTACT,
			resourceId: "estimator",
			startsAt: starts,
			endsAt: ends,
			purpose: "Measure kitchen",
		});
		await syncConnection(deps, w.kit, "calendar");
		const [draft] = await waitingDrafts(deps);
		if (draft === undefined) throw new Error("no draft");
		expect(draft.payload).toContain('Google Calendar "Work"');
		expect(draft.payload).toContain("Visit: Jane");
		expect(draft.payload).not.toContain("Doe");
		expect(w.calendar.events).toEqual([]);
		expect(
			await decideDraft(deps, w.kit, {
				id: draft.id,
				answer: "approve",
				shown_sha256: draft.payload_sha256,
			}),
		).toMatchObject({ outcome: "approved" });
		expect(w.calendar.events).toMatchObject([
			{
				calendar_id: "primary-cal",
				summary: "Visit: Jane",
				starts_at: starts,
				ends_at: ends,
			},
		]);
		// The next read does not prepare it again.
		await syncConnection(deps, w.kit, "calendar");
		expect(await waitingDrafts(deps)).toEqual([]);
		// A second visit, then moved before the yes.
		await deps.db.insert(appointments).values({
			id: "00000000-0000-4000-8000-0000000000f2",
			contactId: CONTACT,
			resourceId: "estimator",
			startsAt: new Date(starts.getTime() + 86_400_000),
			endsAt: new Date(ends.getTime() + 86_400_000),
		});
		await syncConnection(deps, w.kit, "calendar");
		const [next] = await waitingDrafts(deps);
		if (next === undefined) throw new Error("no draft");
		await deps.db
			.update(appointments)
			.set({ status: "cancelled" })
			.where(eq(appointments.id, "00000000-0000-4000-8000-0000000000f2"));
		expect(
			await decideDraft(deps, w.kit, {
				id: next.id,
				answer: "approve",
				shown_sha256: next.payload_sha256,
			}),
		).toEqual({ outcome: "changed" });
		expect(w.calendar.events).toHaveLength(1);
	});

	// Review F-3 (2026-12-13, D-161): a yes acts only on the exact words shown, as for Gmail. A
	// stored title, details or place that differ from the approved payload make nothing.
	test.each([
		["summary", "Visit: Mallory"],
		["description", "Bring the keys to the side door"],
		["location", "1 Elsewhere Road"],
		["calendar_name", "Someone else's"],
		["timezone", "Asia/Tokyo"],
	] as const)(
		"a visit whose stored %s differs from the words shown is refused and nothing is written",
		async (field, value) => {
			await deps.db.insert(contacts).values({
				id: CONTACT,
				fullName: "Jane Doe",
				createdAt: START,
				updatedAt: START,
			});
			const starts = new Date(START.getTime() + 2 * 86_400_000);
			await deps.db.insert(appointments).values({
				id: "00000000-0000-4000-8000-0000000000f3",
				contactId: CONTACT,
				resourceId: "estimator",
				startsAt: starts,
				endsAt: new Date(starts.getTime() + 3_600_000),
				purpose: "Measure kitchen",
			});
			await syncConnection(deps, w.kit, "calendar");
			const [draft] = await waitingDrafts(deps);
			if (draft === undefined) throw new Error("no draft");
			const [row] = await deps.db
				.select({ target: connectionDrafts.target })
				.from(connectionDrafts)
				.where(eq(connectionDrafts.id, draft.id));
			if (row === undefined) throw new Error("no row");
			await deps.db
				.update(connectionDrafts)
				.set({ target: { ...row.target, [field]: value } })
				.where(eq(connectionDrafts.id, draft.id));
			expect(
				await decideDraft(deps, w.kit, {
					id: draft.id,
					answer: "approve",
					shown_sha256: draft.payload_sha256,
				}),
			).toEqual({ outcome: "changed" });
			expect(w.calendar.events).toEqual([]);
			// Put back as shown, the same yes goes through.
			await deps.db
				.update(connectionDrafts)
				.set({ target: row.target })
				.where(eq(connectionDrafts.id, draft.id));
			expect(
				await decideDraft(deps, w.kit, {
					id: draft.id,
					answer: "approve",
					shown_sha256: draft.payload_sha256,
				}),
			).toMatchObject({ outcome: "approved" });
			expect(w.calendar.events).toHaveLength(1);
		},
	);

	test("a calendar that answers with an error keeps the busy times already read", async () => {
		w.calendar.blocks.set("primary-cal", [
			{
				starts_at: new Date(START.getTime() + 86_400_000),
				ends_at: new Date(START.getTime() + 90_000_000),
			},
		]);
		await syncConnection(deps, w.kit, "calendar");
		w.calendar.failNext = ["unreachable"];
		const failed = await syncConnection(deps, w.kit, "calendar");
		expect(failed.outcome).toBe("failed");
		expect(await deps.db.select().from(connectionBusy)).toHaveLength(1);
		expect(await connectionRow(deps.db, "calendar")).toMatchObject({
			state: "connected",
			switched_on: true,
			last_sync_outcome: "failed",
		});
	});
});

describe("QuickBooks: open invoices beside Money; overdue reminders for a yes", () => {
	beforeEach(async () => {
		w.quickbooks.invoices = [
			{
				id: "130",
				number: "1042",
				customer_name: "Acme Ltd",
				customer_email: "ap@acme.test",
				txn_on: "2029-11-01",
				due_on: "2029-12-01",
				total: 1500,
				balance: 1234.5,
				currency: "CAD",
			},
			{
				id: "131",
				number: "1043",
				customer_name: "Bo",
				customer_email: null,
				txn_on: "2029-12-01",
				due_on: "2030-02-01",
				total: 200,
				balance: 200,
				currency: "CAD",
			},
			{
				id: "132",
				number: "1044",
				customer_name: "Odd",
				customer_email: "odd@example.test",
				txn_on: null,
				due_on: "2029-12-01",
				total: 1.005,
				balance: 1.005,
				currency: "CAD",
			},
		];
	});

	test("open invoices are read in minor units; one that cannot be read exactly is left out", async () => {
		await connectNow(deps, w, "quickbooks", ["read_invoices"]);
		await switchConnection(deps, "quickbooks", true);
		const result = await syncConnection(deps, w.kit, "quickbooks");
		expect(result).toMatchObject({
			outcome: "ok",
			counts: { invoices: 2, left_out: 1, drafted: 0 },
		});
		expect(w.realms).toEqual(["sandbox:9130", "sandbox:9130"]);
		const shown = await quickBooksInvoices(deps);
		expect(shown.invoices).toMatchObject([
			{
				number: "1042",
				balance_minor: 123450,
				total_minor: 150000,
				currency: "CAD",
				overdue: true,
			},
			{ number: "1043", balance_minor: 20000, overdue: false },
		]);
		// Paid in QuickBooks: gone at the next read.
		w.quickbooks.invoices = w.quickbooks.invoices.filter((i) => i.id !== "130");
		await syncConnection(deps, w.kit, "quickbooks");
		expect(
			(await deps.db.select().from(connectionInvoices)).map(
				(i) => i.externalId,
			),
		).toEqual(["131"]);
		await disconnectConnection(deps, w.kit, "quickbooks");
		expect(await deps.db.select().from(connectionInvoices)).toEqual([]);
		expect(w.intuit.revoked).toHaveLength(1);
	});

	test("an overdue invoice with an address gets one reminder; a yes needs Gmail drafts on", async () => {
		await connectNow(deps, w, "quickbooks", [
			"read_invoices",
			"draft_reminders",
		]);
		await switchConnection(deps, "quickbooks", true);
		await syncConnection(deps, w.kit, "quickbooks");
		await syncConnection(deps, w.kit, "quickbooks");
		const waiting = await waitingDrafts(deps);
		expect(waiting).toHaveLength(1);
		const [reminder] = waiting;
		if (reminder === undefined) throw new Error("no reminder");
		expect(reminder.money).toEqual({ minor: 123450, currency: "CAD" });
		expect(reminder.payload).toContain("CAD 1234.50 is still open");
		expect(
			await decideDraft(deps, w.kit, {
				id: reminder.id,
				answer: "approve",
				shown_sha256: reminder.payload_sha256,
			}),
		).toMatchObject({ outcome: "refused" });
		await connectNow(deps, w, "gmail", ["draft_replies"]);
		await switchConnection(deps, "gmail", true);
		expect(
			await decideDraft(deps, w.kit, {
				id: reminder.id,
				answer: "approve",
				shown_sha256: reminder.payload_sha256,
			}),
		).toMatchObject({ outcome: "approved" });
		expect(w.gmail.drafts).toMatchObject([
			{
				to: "ap@acme.test",
				subject: "Reminder: invoice 1042",
				thread_id: null,
			},
		]);
		// Intuit rotates refresh tokens: the newest is kept.
		const grant = await w.vault.read("quickbooks");
		expect(grant.ok && w.intuit.live.has(grant.grant.refresh_token)).toBe(true);
	});
});

// Review F-7 (2026-12-13, D-161): an erased contact's address and words leave the connection
// tables too, and the age purge clears them even when no connection is reading.
describe("retention of what the connections read", () => {
	beforeEach(() => {
		w.quickbooks.invoices = [
			{
				id: "140",
				number: "2001",
				customer_name: "Jane Doe",
				customer_email: "jane@example.test",
				txn_on: "2029-11-01",
				due_on: "2029-12-01",
				total: 500,
				balance: 500,
				currency: "CAD",
			},
			{
				id: "141",
				number: "2002",
				customer_name: "Kim Other",
				customer_email: "kim@example.test",
				txn_on: "2029-11-01",
				due_on: "2029-12-01",
				total: 700,
				balance: 700,
				currency: "CAD",
			},
		];
	});

	test("erasing a contact deletes their waiting replies, reminders, visits and invoices, and nobody else's", async () => {
		await connectNow(deps, w, "gmail", ["read_inquiries", "draft_replies"]);
		await switchConnection(deps, "gmail", true);
		await connectNow(deps, w, "quickbooks", [
			"read_invoices",
			"draft_reminders",
		]);
		await switchConnection(deps, "quickbooks", true);
		w.gmail.add(GANDALF, inquiry("r1", "Jane Doe <jane@example.test>", "deck"));
		w.gmail.add(
			GANDALF,
			inquiry("r2", "Kim Other <kim@example.test>", "fence"),
		);
		await syncConnection(deps, w.kit, "gmail");
		await syncConnection(deps, w.kit, "quickbooks");
		const [jane] = await deps.db
			.select({ id: contacts.id })
			.from(contacts)
			.where(eq(contacts.email, "jane@example.test"));
		if (jane === undefined) throw new Error("no contact");
		// A visit for her, waiting for the calendar.
		const starts = new Date(START.getTime() + 2 * 86_400_000);
		await deps.db.insert(appointments).values({
			id: "00000000-0000-4000-8000-0000000000e1",
			contactId: jane.id,
			resourceId: "estimator",
			startsAt: starts,
			endsAt: new Date(starts.getTime() + 3_600_000),
			purpose: "Deck",
		});
		await connectNow(deps, w, "calendar", ["write_visits"]);
		await switchConnection(deps, "calendar", true);
		await syncConnection(deps, w.kit, "calendar");
		const all = await deps.db.select().from(connectionDrafts);
		expect(all.map((d) => d.kind).sort()).toEqual([
			"calendar_visit",
			"gmail_reply",
			"gmail_reply",
			"invoice_reminder",
			"invoice_reminder",
		]);
		expect(await deps.db.select().from(connectionInvoices)).toHaveLength(2);
		// Re-review N-3 (D-163): the dry run counts what the erase does, and both are in the counts.
		const dry = await previewContactDeletion(deps, jane.id);
		const done = await deleteContactData(deps, jane.id, "owner");
		expect(done.ok).toBe(true);
		expect(done.ok && done.value).toMatchObject({
			connection_drafts: 3,
			connection_invoices: 1,
			connection_drafts_kept: 0,
			connection_invoices_kept: 0,
		});
		expect(dry.ok && done.ok && dry.value).toEqual(done.ok && done.value);
		const left = await deps.db.select().from(connectionDrafts);
		expect(left.map((d) => d.kind).sort()).toEqual([
			"gmail_reply",
			"invoice_reminder",
		]);
		expect(JSON.stringify(left)).not.toContain("jane@example.test");
		expect(JSON.stringify(left)).not.toContain("Jane");
		const invoices = await deps.db.select().from(connectionInvoices);
		expect(invoices.map((i) => i.customerEmail)).toEqual(["kim@example.test"]);
	});

	// Re-review N-3 (D-163): an address two contacts share (a household, a business mailbox) is not
	// proof that a reply or invoice is the erased one's; those rows stay and are counted as kept.
	test("an address another contact also holds: only rows tied to the erased contact go; the rest stay, counted as kept", async () => {
		await connectNow(deps, w, "gmail", ["read_inquiries", "draft_replies"]);
		await switchConnection(deps, "gmail", true);
		await connectNow(deps, w, "quickbooks", [
			"read_invoices",
			"draft_reminders",
		]);
		await switchConnection(deps, "quickbooks", true);
		w.gmail.add(GANDALF, inquiry("r1", "Jane Doe <jane@example.test>", "deck"));
		await syncConnection(deps, w.kit, "gmail");
		await syncConnection(deps, w.kit, "quickbooks");
		const [jane] = await deps.db
			.select({ id: contacts.id })
			.from(contacts)
			.where(eq(contacts.email, "jane@example.test"));
		if (jane === undefined) throw new Error("no contact");
		// Her partner, on the same household mailbox (stored as typed).
		const partner = "00000000-0000-4000-8000-0000000000f1";
		await deps.db.insert(contacts).values({
			id: partner,
			fullName: "Sam Doe",
			email: " Jane@Example.test ",
			createdAt: START,
			updatedAt: START,
		});
		const starts = new Date(START.getTime() + 2 * 86_400_000);
		await deps.db.insert(appointments).values({
			id: "00000000-0000-4000-8000-0000000000e1",
			contactId: jane.id,
			resourceId: "estimator",
			startsAt: starts,
			endsAt: new Date(starts.getTime() + 3_600_000),
			purpose: "Deck",
		});
		await connectNow(deps, w, "calendar", ["write_visits"]);
		await switchConnection(deps, "calendar", true);
		await syncConnection(deps, w.kit, "calendar");
		const before = await deps.db.select().from(connectionDrafts);
		expect(before.map((d) => d.kind).sort()).toEqual([
			"calendar_visit",
			"gmail_reply",
			"invoice_reminder",
			"invoice_reminder",
		]);
		const dry = await previewContactDeletion(deps, jane.id);
		const done = await deleteContactData(deps, jane.id, "owner");
		expect(done.ok && done.value).toMatchObject({
			connection_drafts: 1,
			connection_invoices: 0,
			connection_drafts_kept: 2,
			connection_invoices_kept: 1,
		});
		expect(dry.ok && done.ok && dry.value).toEqual(done.ok && done.value);
		// Her visit is gone; the shared mailbox's reply, reminder and invoice stay for the owner.
		const left = await deps.db.select().from(connectionDrafts);
		expect(left.map((d) => d.kind).sort()).toEqual([
			"gmail_reply",
			"invoice_reminder",
			"invoice_reminder",
		]);
		expect(
			(await deps.db.select().from(connectionInvoices))
				.map((i) => i.customerEmail)
				.sort(),
		).toEqual(["jane@example.test", "kim@example.test"]);
		// The tombstone carries the counts, and no address.
		const [tomb] = await deps.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.action, "contact_deleted"));
		expect(tomb?.data).toMatchObject({
			connection_drafts: 1,
			connection_invoices: 0,
			connection_drafts_kept: 2,
			connection_invoices_kept: 1,
		});
		expect(JSON.stringify(tomb)).not.toContain("example.test");
		// Once the partner is erased too, the address is nobody else's: the rest goes.
		const second = await deleteContactData(deps, partner, "owner");
		expect(second.ok && second.value).toMatchObject({
			connection_drafts: 2,
			connection_invoices: 1,
			connection_drafts_kept: 0,
			connection_invoices_kept: 0,
		});
		const after = await deps.db.select().from(connectionDrafts);
		expect(after.map((d) => d.kind)).toEqual(["invoice_reminder"]);
		expect(JSON.stringify(after)).not.toContain("jane@example.test");
	});

	test("the retention purge deletes decided drafts and unseen invoices after 30 days, with no connection reading", async () => {
		await connectNow(deps, w, "quickbooks", [
			"read_invoices",
			"draft_reminders",
		]);
		await switchConnection(deps, "quickbooks", true);
		await syncConnection(deps, w.kit, "quickbooks");
		const [one] = await waitingDrafts(deps);
		if (one === undefined) throw new Error("no draft");
		await decideDraft(deps, w.kit, {
			id: one.id,
			answer: "decline",
			shown_sha256: one.payload_sha256,
		});
		await switchConnection(deps, "quickbooks", false);
		// Switched off, the invoices were forgotten already; put one back as if read long ago.
		await deps.db.insert(connectionInvoices).values({
			id: "00000000-0000-4000-8000-0000000000e2",
			externalId: "old-1",
			customerName: "Old Person",
			customerEmail: "old@example.test",
			totalMinor: 100,
			balanceMinor: 100,
			currency: "CAD",
			seenAt: START,
		});
		const later = new Date(START.getTime() + 31 * 86_400_000);
		deps.clock.set(later);
		await purgeExpiredPersonalData(deps, later);
		expect(await deps.db.select().from(connectionInvoices)).toEqual([]);
		const drafts = await deps.db.select().from(connectionDrafts);
		expect(drafts.filter((d) => d.state !== "waiting")).toEqual([]);
	});
});
