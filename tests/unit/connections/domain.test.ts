import { describe, expect, test } from "vitest";
import {
	CALENDAR_EVENTS_OWNED,
	CALENDAR_FREEBUSY,
	CALENDAR_LIST_READONLY,
	CATALOG,
	type ConnectionRecord,
	canSwitchOn,
	checkGranted,
	checkUses,
	draftPayload,
	GMAIL_COMPOSE,
	GMAIL_READONLY,
	grantedUses,
	inquiryReply,
	invoiceReminder,
	oneLine,
	parseFrom,
	QUICKBOOKS_ACCOUNTING,
	replySubject,
	scopesFor,
	shownState,
	useIsOn,
	visitEvent,
} from "../../../src/domain/connections/index.js";
import {
	decimalTextToMinor,
	jsonNumberToMinor,
} from "../../../src/domain/pricing/external_amounts.js";

const record = (over: Partial<ConnectionRecord> = {}): ConnectionRecord => ({
	name: "gmail",
	state: "connected",
	switched_on: true,
	granted_scopes: [GMAIL_READONLY, GMAIL_COMPOSE],
	uses: ["read_inquiries", "draft_replies"],
	...over,
});

describe("the uses and their scopes", () => {
	test("exactly the scopes of the uses picked, never gmail.send or full access", () => {
		expect(scopesFor("gmail", ["read_inquiries"])).toEqual([GMAIL_READONLY]);
		expect(scopesFor("gmail", ["read_inquiries", "draft_replies"])).toEqual(
			[GMAIL_COMPOSE, GMAIL_READONLY].sort(),
		);
		expect(scopesFor("calendar", ["busy_times"])).toEqual(
			[CALENDAR_FREEBUSY, CALENDAR_LIST_READONLY].sort(),
		);
		expect(scopesFor("calendar", ["write_visits"])).toEqual(
			[CALENDAR_EVENTS_OWNED, CALENDAR_LIST_READONLY].sort(),
		);
		expect(
			scopesFor("quickbooks", ["read_invoices", "draft_reminders"]),
		).toEqual([QUICKBOOKS_ACCOUNTING]);
		const every = Object.values(CATALOG).flatMap((c) =>
			c.uses.flatMap((u) => u.scopes),
		);
		for (const scope of every) {
			expect(scope).not.toMatch(
				/gmail\.send|mail\.google\.com|gmail\.modify|auth\/calendar$/,
			);
		}
	});

	test("uses are checked: known, not repeated, at least one, stored in catalogue order", () => {
		expect(checkUses("gmail", [])).toEqual({
			ok: false,
			problem: { code: "none_chosen" },
		});
		expect(checkUses("gmail", ["send_mail"])).toEqual({
			ok: false,
			problem: { code: "unknown_use", use: "send_mail" },
		});
		expect(checkUses("gmail", ["read_inquiries", "read_inquiries"])).toEqual({
			ok: false,
			problem: { code: "repeated", use: "read_inquiries" },
		});
		expect(checkUses("gmail", ["draft_replies", "read_inquiries"])).toEqual({
			ok: true,
			uses: ["read_inquiries", "draft_replies"],
		});
	});

	test("a use counts as granted only when all its scopes were granted", () => {
		expect(grantedUses("calendar", [CALENDAR_FREEBUSY])).toEqual([]);
		expect(
			grantedUses("calendar", [CALENDAR_FREEBUSY, CALENDAR_LIST_READONLY]),
		).toEqual(["busy_times"]);
		expect(checkGranted("gmail", [GMAIL_READONLY], ["draft_replies"])).toEqual({
			ok: false,
			problem: { code: "not_granted", use: "draft_replies" },
		});
	});
});

describe("the state shown and the switch", () => {
	test("off by default after connecting; on only when switched; disconnected is not connected", () => {
		expect(shownState(undefined)).toBe("not_connected");
		expect(shownState(record({ switched_on: false }))).toBe("off");
		expect(shownState(record())).toBe("on");
		expect(
			shownState(record({ state: "needs_reconnect", switched_on: false })),
		).toBe("needs_reconnect");
		expect(
			shownState(record({ state: "disconnected", switched_on: false })),
		).toBe("not_connected");
	});

	test("a use is on only when the connection is on and the use is chosen and granted", () => {
		expect(useIsOn(record(), "draft_replies")).toBe(true);
		expect(useIsOn(record({ switched_on: false }), "draft_replies")).toBe(
			false,
		);
		expect(useIsOn(record({ uses: ["read_inquiries"] }), "draft_replies")).toBe(
			false,
		);
		expect(
			useIsOn(record({ granted_scopes: [GMAIL_READONLY] }), "draft_replies"),
		).toBe(false);
		expect(useIsOn(undefined, "read_inquiries")).toBe(false);
	});

	test("switching on needs a live connection with a use", () => {
		expect(canSwitchOn(undefined)).toEqual({ ok: false, why: "not_connected" });
		expect(
			canSwitchOn(record({ state: "needs_reconnect", switched_on: false })),
		).toEqual({ ok: false, why: "needs_reconnect" });
		expect(canSwitchOn(record({ uses: [] }))).toEqual({
			ok: false,
			why: "no_uses",
		});
		expect(canSwitchOn(record({ switched_on: false }))).toEqual({ ok: true });
	});
});

describe("the words prepared", () => {
	test("a header can never carry a second line", () => {
		expect(oneLine("Hello\r\nBcc: someone@example.test")).toBe(
			"Hello Bcc: someone@example.test",
		);
		expect(replySubject("Quote\nBcc: x@example.test")).toBe(
			"Re: Quote Bcc: x@example.test",
		);
		expect(replySubject("RE: kitchen")).toBe("RE: kitchen");
		expect(replySubject("")).toBe("Re: your message");
	});

	test("From headers are read as name and address, or refused", () => {
		expect(parseFrom('"Jane Doe" <Jane@Example.test>')).toEqual({
			name: "Jane Doe",
			address: "jane@example.test",
		});
		expect(parseFrom("jane@example.test")).toEqual({
			name: null,
			address: "jane@example.test",
		});
		expect(parseFrom("Jane <not an address>")).toBeUndefined();
		expect(parseFrom("evil@example.test, other@example.test")).toBeUndefined();
	});

	test("the reply promises only a follow-up, and its payload is exactly what a yes covers", () => {
		const reply = inquiryReply({
			to: "jane@example.test",
			name: "Jane Doe",
			subject: "Deck",
			business_name: "Birchline Builders",
		});
		expect(reply.body).toBe(
			"Hi Jane,\n\nThank you for your message. We have it, and Birchline Builders will get back to you soon.\n\nBirchline Builders",
		);
		expect(reply.subject).toBe("Re: Deck");
		expect(reply.payload).toBe(
			draftPayload("reply", reply.to, reply.subject, reply.body),
		);
		expect(reply.payload.split("\n")[0]).toContain("It is not sent");
		const unnamed = inquiryReply({
			to: "x@example.test",
			name: null,
			subject: "",
			business_name: null,
		});
		expect(unnamed.body).toBe(
			"Hello,\n\nThank you for your message. We have it, and we will get back to you soon.",
		);
	});

	test("the reminder names the balance in the currency's own minor unit", () => {
		const r = invoiceReminder({
			to: "a@example.test",
			customer: "Acme",
			number: "1042",
			balance_minor: 123450,
			currency: "CAD",
			due_on: "2026-11-30",
			business_name: "Birchline",
		});
		expect(r.subject).toBe("Reminder: invoice 1042");
		expect(r.body).toContain(
			"invoice 1042 was due on 2026-11-30, and CAD 1234.50 is still open.",
		);
		const yen = invoiceReminder({
			to: "a@example.test",
			customer: null,
			number: null,
			balance_minor: 500,
			currency: "JPY",
			due_on: "2026-11-30",
			business_name: null,
		});
		expect(yen.body).toContain("JPY 500 is still open");
	});

	test("a visit shows only a first name unless the owner chose full details", () => {
		const base = {
			calendar: "Work",
			name: "Jane Doe",
			purpose: "Kitchen measure",
			address: "12 Elm St",
			starts_at: new Date("2026-12-15T15:00:00Z"),
			ends_at: new Date("2026-12-15T16:00:00Z"),
			timezone: "America/Toronto",
		};
		const small = visitEvent({ ...base, details: "first_name_and_area" });
		expect(small.summary).toBe("Visit: Jane");
		expect(small.location).toBeNull();
		expect(small.payload).not.toContain("Elm");
		const full = visitEvent({ ...base, details: "full" });
		expect(full.summary).toBe("Visit: Jane Doe");
		expect(full.location).toBe("12 Elm St");
		expect(full.payload).toContain("10:00");
	});
});

describe("amounts from another system become minor units exactly, or not at all", () => {
	test("decimals", () => {
		expect(decimalTextToMinor("1234.5", "CAD")).toBe(123450);
		expect(decimalTextToMinor("1234.50", "CAD")).toBe(123450);
		expect(decimalTextToMinor("0", "CAD")).toBe(0);
		expect(decimalTextToMinor("500", "JPY")).toBe(500);
		expect(decimalTextToMinor("1.234", "KWD")).toBe(1234);
		expect(decimalTextToMinor("1.005", "CAD")).toBeUndefined();
		expect(decimalTextToMinor("1.5", "JPY")).toBeUndefined();
		expect(decimalTextToMinor("12", "XYZ")).toBeUndefined();
		expect(decimalTextToMinor("1e3", "CAD")).toBeUndefined();
		expect(decimalTextToMinor("-3.20", "CAD")).toBe(-320);
	});
	test("JSON numbers", () => {
		expect(jsonNumberToMinor(1234.5, "CAD")).toBe(123450);
		expect(jsonNumberToMinor(0.1 + 0.2, "CAD")).toBeUndefined();
		expect(jsonNumberToMinor(1e21, "CAD")).toBeUndefined();
		expect(jsonNumberToMinor("12.00", "CAD")).toBeUndefined();
		expect(jsonNumberToMinor(Number.NaN, "CAD")).toBeUndefined();
	});
});
