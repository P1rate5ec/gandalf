import type { Today } from "../api/types";
import { needHref } from "../lib/links";
import { noteWords } from "../screens/JobScreen";
import { needsOf } from "../screens/TodayScreen";
import { addDays, amountText, formatYmd, parseAmount, plainWord, todayIn } from "../lib/format";
import { containsCardNumber, deliveryLabel, displayName, formatExpires, formatMoney, formatTime, formatWhen, redactCards, telUrl } from "../lib/format";

describe("formatMoney (integer minor units, display only)", () => {
	it("formats CAD cents", () => {
		expect(formatMoney({ minor: 123456, currency: "CAD" })).toBe("$1,234.56");
		expect(formatMoney({ minor: 5, currency: "CAD" })).toBe("$0.05");
		expect(formatMoney({ minor: 0, currency: "CAD" })).toBe("$0.00");
	});
	it("keeps the sign of refunds and credits", () => {
		expect(formatMoney({ minor: -2550, currency: "CAD" })).toBe("-$25.50");
	});
	it("uses the currency's own minor digits", () => {
		expect(formatMoney({ minor: 1500, currency: "JPY" })).toMatch(/1,500/);
		expect(formatMoney({ minor: 1500, currency: "JPY" })).not.toMatch(/\./);
		expect(formatMoney({ minor: 12345, currency: "KWD" })).toMatch(/12\.345/);
	});
	it("never shows float drift on large amounts", () => {
		expect(formatMoney({ minor: 900719925474099, currency: "CAD" })).toBe("$9,007,199,254,740.99");
		expect(formatMoney({ minor: 10, currency: "CAD" })).toBe("$0.10");
	});
	it("refuses malformed amounts instead of guessing", () => {
		expect(formatMoney({ minor: 12.5, currency: "CAD" })).toBe("Amount unclear");
		expect(formatMoney({ minor: Number.NaN, currency: "CAD" })).toBe("Amount unclear");
		expect(formatMoney({ minor: 100, currency: "NOT A CODE" })).toBe("Amount unclear");
		expect(formatMoney(null)).toBe("Not set yet");
	});
});

describe("times: UTC inside, business timezone on screen", () => {
	const iso = "2026-12-12T14:30:00Z"; // 9:30 in Toronto (UTC-5 in December)
	it("formats in the business's zone, not the phone's", () => {
		expect(formatTime(iso, "America/Toronto")).toMatch(/^9:30\s?a\.m\.$/);
		expect(formatTime(iso, "Asia/Tokyo")).toMatch(/^11:30\s?p\.m\.$/);
		expect(formatTime(iso, "UTC")).toMatch(/^2:30\s?p\.m\.$/);
	});
	it("handles daylight saving", () => {
		expect(formatTime("2026-07-01T14:30:00Z", "America/Toronto")).toMatch(/^10:30\s?a\.m\.$/);
	});
	it("says today / yesterday / tomorrow by the business's calendar day", () => {
		const now = new Date("2026-12-12T15:00:00Z");
		expect(formatWhen(iso, "America/Toronto", now)).toMatch(/^Today 9:30/);
		// 03:00 UTC on the 13th is still the 12th in Toronto.
		expect(formatWhen("2026-12-13T03:00:00Z", "America/Toronto", now)).toMatch(/^Today 10:00\s?p\.m\./);
		expect(formatWhen("2026-12-13T03:00:00Z", "UTC", now)).toMatch(/^Tomorrow/);
		expect(formatWhen("2026-12-11T15:00:00Z", "America/Toronto", now)).toMatch(/^Yesterday/);
	});
	it("does not invent a time from garbage", () => {
		expect(formatTime("not a date", "UTC")).toBe("Time unclear");
	});
	it("counts down approvals", () => {
		const now = new Date("2026-12-12T15:00:00Z");
		expect(formatExpires("2026-12-12T18:00:00Z", now)).toBe("Runs out in 3 hours");
		expect(formatExpires("2026-12-12T14:00:00Z", now)).toBe("Expired");
	});
});

describe("delivery labels", () => {
	it("never calls a simulated send 'sent'", () => {
		expect(deliveryLabel("simulated")).toBe("Simulated, not sent");
		expect(deliveryLabel("simulated")).not.toMatch(/^sent/i);
		expect(deliveryLabel("sent")).toBe("Sent");
		expect(deliveryLabel("awaiting_approval")).toBe("Waiting for your OK");
		expect(deliveryLabel("failed")).toBe("Didn't send");
		expect(deliveryLabel(undefined)).toBeNull();
	});
});

describe("card numbers never shown", () => {
	it("hides Luhn-valid card numbers and leaves phone numbers alone", () => {
		expect(redactCards("card 4242 4242 4242 4242 ok")).toBe("card [card number hidden] ok");
		expect(redactCards("call +1 416 555 0187")).toBe("call +1 416 555 0187");
		expect(containsCardNumber("4111-1111-1111-1111")).toBe(true);
		expect(containsCardNumber("INV-1043 $3,180.00")).toBe(false);
	});
});

describe("small helpers", () => {
	it("names unknown callers plainly", () => {
		expect(displayName(null, "+1 905 555 0199")).toBe("+1 905 555 0199");
		expect(displayName(null, null)).toBe("Unknown caller");
	});
	it("builds tel: links from shown numbers", () => {
		expect(telUrl("+1 (416) 555-0187")).toBe("tel:+14165550187");
		expect(telUrl("n/a")).toBeNull();
	});
});

describe("typed amounts (string work only, never a float)", () => {
	it("reads plain amounts into minor units", () => {
		expect(parseAmount("1250", "CAD")).toEqual({ minor: 125000, currency: "CAD" });
		expect(parseAmount("$1,250.5", "cad")).toEqual({ minor: 125050, currency: "CAD" });
		expect(parseAmount("0.07", "CAD")).toEqual({ minor: 7, currency: "CAD" });
		expect(parseAmount("1500", "JPY")).toEqual({ minor: 1500, currency: "JPY" });
	});
	it("refuses anything else", () => {
		for (const bad of ["", "0", "-5", "1.234", "1e3", "abc", "12.3.4", "1500.5"]) expect(parseAmount(bad, bad === "1500.5" ? "JPY" : "CAD")).toBeNull();
	});
	it("prefills from minor units", () => {
		expect(amountText({ minor: 318000, currency: "CAD" })).toBe("3180.00");
		expect(amountText({ minor: 5, currency: "CAD" })).toBe("0.05");
	});
});

describe("business calendar days", () => {
	it("takes today from the business's zone and adds whole days", () => {
		expect(todayIn("America/Toronto", new Date("2026-12-13T03:00:00Z"))).toBe("2026-12-12");
		expect(addDays("2026-12-25", 15)).toBe("2027-01-09");
		expect(formatYmd("2027-01-09")).toMatch(/Sat, Jan\.? 9/);
	});
	it("says machine words plainly", () => {
		expect(plainWord("part_paid")).toBe("Part paid");
		expect(plainWord("awaiting_release")).toBe("Waiting for your OK");
		expect(plainWord("e_transfer")).toBe("e-Transfer");
	});
	it("reads an as-built job note", () => {
		expect(noteWords("job started 2026-12-12T14:30:00.000Z", "America/Toronto")).toMatch(/^Job started · (Today|Yesterday|Sat|Fri|.*)9:30/);
		expect(noteWords("Free words", "UTC")).toBe("Free words");
	});
});

describe("Today's needs-you list", () => {
	const today: Today = {
		greeting: "Hi",
		brief: "",
		appointments: [],
		counts: { calls_today: 0, new_leads: 0, approvals: 2, unpaid_invoices: 0 },
		needs_you: [
			{ id: "message:a", kind: "approval", title: "Send this message?", detail: "sms to Ada", at: "2026-12-12T10:00:00Z", link: { tab: "approve", id: "message:a" } },
			{ id: "campaign:b", kind: "approval", title: "Start this campaign?", detail: "14 people", at: "2026-12-12T10:00:00Z", link: { tab: "approve", id: "campaign:b" } },
			{ id: "task:t", kind: "callback", title: "Call back Priya", detail: "", at: "2026-12-12T10:00:00Z", link: { tab: "inbox" } },
			{ id: "invoice:i", kind: "invoice", title: "Invoice 1043 is overdue", detail: "", at: "2026-12-12T10:00:00Z", link: { tab: "money", id: "i" } },
		],
	};
	it("folds approvals into one card and adds alerts and unanswered questions", () => {
		const needs = needsOf(
			today,
			[
				{ id: "al", kind: "urgent_call", status: "queued", call_id: "c", task_id: null, at: "2026-12-12T09:00:00Z", acknowledged_at: null },
				{ id: "seen", kind: "urgent_call", status: "queued", call_id: "c", task_id: null, at: "2026-12-12T09:00:00Z", acknowledged_at: "2026-12-12T09:05:00Z" },
			],
			[{ id: "q", kind: "fact", label: "Heated floors?", count: 3, first_at: "2026-12-01T00:00:00Z", last_at: "2026-12-12T00:00:00Z", example_call_id: null }],
		);
		expect(needs.map((n) => n.href)).toEqual(["/alerts", "/approve", "/tasks", "/invoices/i", "/unanswered"]);
		expect(needs[0]!.title).toBe("Urgent call alert");
		expect(needs[1]!.title).toBe("2 waiting for your OK");
	});
	it("still works when the v2 lists can't be read", () => {
		expect(needsOf(today, null, null).map((n) => n.id)).toEqual(["approvals", "task:t", "invoice:i"]);
	});
	it("sends a task with no id to Tasks and a linked thread to it", () => {
		expect(needHref({ kind: "task", link: { tab: "inbox" } })).toBe("/tasks");
		expect(needHref({ kind: "callback", link: { tab: "inbox", id: "c 1" } })).toBe("/thread/c%201");
		expect(needHref({ kind: "question", link: { tab: "ask" } })).toBe("/ask");
	});
});

describe("formatPhone", () => {
	it("spaces North American numbers and leaves others alone", () => {
		const { formatPhone } = require("../lib/format");
		expect(formatPhone("+16475550133")).toBe("+1 647 555 0133");
		expect(formatPhone(" +442071234567 ")).toBe("+442071234567");
		expect(displayName(null, "+14165550187")).toBe("+1 416 555 0187");
	});
});
