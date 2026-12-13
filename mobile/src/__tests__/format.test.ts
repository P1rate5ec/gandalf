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
