import { describe, expect, test } from "vitest";
import { noteKinds, say } from "./support.js";

describe("email addresses", () => {
	test.each([
		["info@example.com", "info at example dot com"],
		["John.Doe@Example.COM", "john dot doe at example dot com"],
		["j.smith42@mail.co.uk", "J dot smith four two at mail dot co dot uk"],
		[
			"sales_team+quotes@nick-builds.com",
			"sales underscore team plus quotes at nick dash builds dot com",
		],
		["Email info@example.com.", "Email info at example dot com."],
		["(info@example.com)", "(info at example dot com)"],
		["a1@b2c.io", "A one at B two C dot io"],
	])("%s", (written, spoken) => {
		expect(say(written)).toBe(spoken);
	});

	test("K-02: a label holding a charge or free word is spelled, never said", () => {
		expect(say("nocharge@freegift.com")).toBe(
			"N O C H A R G E at F R E E G I F T dot com",
		);
	});

	test("the local part can be spelled by option", () => {
		expect(say("info@example.com", { spellEmailLocalPart: true })).toBe(
			"I N F O at example dot com",
		);
	});
});

describe("web addresses", () => {
	test.each([
		["www.example.com", "W W W dot example dot com"],
		["https://example.com/quote", "example dot com slash quote"],
		["http://www.example.com", "W W W dot example dot com"],
		["example.com", "example dot com"],
		["example.com/get-quote/", "example dot com slash get dash quote"],
		["Visit example.com.", "Visit example dot com."],
		["nickbuilds.co.tt", "nickbuilds dot co dot tt"],
	])("%s", (written, spoken) => {
		expect(say(written)).toBe(spoken);
	});

	test("a query string is not speakable: left and noted", () => {
		expect(say("https://example.com/?q=1")).toBe("https://example.com/?q=1");
		expect(noteKinds("https://example.com/?q=1")).toEqual(["left_alone"]);
	});

	test.each([["plan.pdf"], ["e.g. this"], ["node.js"], ["end.Next"]])(
		"not a web address: %s",
		(written) => {
			expect(say(written)).toBe(written);
		},
	);
});

describe("alphanumeric codes: spelled, with a pause between groups", () => {
	test.each([
		["AB1234", "A B one two three four"],
		["INV-2026-0042", "I N V, two zero two six, zero zero four two"],
		["4B", "four B"],
		["K-07", "K, zero seven"],
		["x7Kq2", "X seven K Q two"],
		["B2B", "B two B"],
		["Your code is QT-1042.", "Your code is Q T, one zero four two."],
	])("%s", (written, spoken) => {
		expect(say(written)).toBe(spoken);
	});

	test.each([["abc123"], ["iPhone15"], ["T-shirt"], ["ABC"]])(
		"not a code, letters left as written: %s",
		(written) => {
			expect(say(written)).toBe(written);
		},
	);

	test("a word joined to a number is not a code", () => {
		expect(say("COVID-19")).toBe("COVID-nineteen");
		expect(say("COVID19")).toBe("COVID19");
		expect(say("ROOM12")).toBe("ROOM12");
		expect(say("24-HOUR")).toBe("twenty-four-HOUR");
	});
});
