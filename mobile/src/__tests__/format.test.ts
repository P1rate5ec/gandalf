import type { Today } from "../api/types";
import {
	addDays,
	amountText,
	containsCardNumber,
	deliveryLabel,
	displayName,
	formatExpires,
	formatMoney,
	formatTime,
	formatWhen,
	formatYmd,
	parseAmount,
	plainWord,
	redactCards,
	telUrl,
	todayIn,
} from "../lib/format";
import { needHref } from "../lib/links";
import { noteWords } from "../screens/JobScreen";
import { needsOf } from "../screens/TodayScreen";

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
			{
				id: "message:a",
				kind: "approval",
				title: "Send this message?",
				detail: "sms to Ada",
				at: "2026-12-12T10:00:00Z",
				link: { tab: "approve", id: "message:a" },
			},
			{
				id: "campaign:b",
				kind: "approval",
				title: "Start this campaign?",
				detail: "14 people",
				at: "2026-12-12T10:00:00Z",
				link: { tab: "approve", id: "campaign:b" },
			},
			{ id: "task:t", kind: "callback", title: "Call back Priya", detail: "", at: "2026-12-12T10:00:00Z", link: { tab: "inbox" } },
			{ id: "invoice:i", kind: "invoice", title: "Invoice 1043 is overdue", detail: "", at: "2026-12-12T10:00:00Z", link: { tab: "money", id: "i" } },
		],
	};
	it("puts alerts first, folds approvals, keeps the computer's order, and needs no other call", () => {
		const one: Today = {
			...today,
			needs_you: [
				...today.needs_you.slice(0, 2),
				{ id: "alert:al", kind: "alert", title: "Urgent call", detail: "Leak", at: "2026-12-12T09:00:00Z", link: { tab: "alerts", id: "al" } },
				{ id: "task:t", kind: "callback", title: "Call back Priya", detail: "", at: "2026-12-12T10:00:00Z", link: { tab: "tasks", id: "t" } },
				{
					id: "unanswered:q",
					kind: "unanswered",
					title: "Heated floors?",
					detail: "Heated floors? (asked 3 times)",
					at: "2026-12-12T00:00:00Z",
					link: { tab: "unanswered", id: "q" },
				},
				today.needs_you[3]!,
			],
		};
		const needs = needsOf(one);
		expect(needs.map((n) => n.href)).toEqual(["/alerts", "/approve", "/tasks", "/unanswered", "/invoices/i"]);
		expect(needs[0]).toMatchObject({ id: "alert:al", title: "Urgent call", urgent: true });
		expect(needs[1]!.title).toBe("2 waiting for your OK");
	});
	it("folds several alerts and several unanswered questions into one card each", () => {
		const al = (n: number) => ({
			id: `alert:${n}`,
			kind: "alert" as const,
			title: `Alert ${n}`,
			detail: "",
			at: "2026-12-12T09:00:00Z",
			link: { tab: "alerts", id: String(n) },
		});
		const q = (n: number) => ({
			id: `unanswered:${n}`,
			kind: "unanswered" as const,
			title: `Q${n}`,
			detail: "",
			at: "2026-12-12T09:00:00Z",
			link: { tab: "unanswered", id: String(n) },
		});
		const needs = needsOf({ ...today, needs_you: [al(1), al(2), q(1), q(2)] });
		expect(needs.map((n) => [n.id, n.title])).toEqual([
			["alerts", "2 urgent alerts"],
			["unanswered", "Callers asked 2 things Gandalf couldn't answer"],
		]);
	});
	it("works with an older computer's list", () => {
		expect(needsOf(today).map((n) => n.id)).toEqual(["approvals", "task:t", "invoice:i"]);
	});
	it("sends tasks, alerts and unanswered links to their lists, and an unknown tab to Today", () => {
		expect(needHref({ kind: "task", link: { tab: "inbox" } })).toBe("/tasks");
		expect(needHref({ kind: "task", link: { tab: "tasks", id: "t1" } })).toBe("/tasks");
		expect(needHref({ kind: "alert", link: { tab: "alerts", id: "a1" } })).toBe("/alerts");
		expect(needHref({ kind: "unanswered", link: { tab: "unanswered", id: "q1" } })).toBe("/unanswered");
		expect(needHref({ kind: "callback", link: { tab: "inbox", id: "c 1" } })).toBe("/thread/c%201");
		expect(needHref({ kind: "question", link: { tab: "ask", id: "q" } })).toBe("/ask");
		expect(needHref({ kind: "task", link: { tab: "somewhere_new", id: "x" } })).toBe("/");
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
