// td-fix F-7, coordinator ruling R11 (a): a bare number the caller says is a caller figure
// (caller class of the call's ledger, the one `evaluate_offer` reads through `hasCallerCents`)
// when the wording around it makes it a price: followed by "each", "per <unit>", "apiece",
// "a board / a piece / a unit", or "then"; or preceded by "how about", "would you take",
// "can you do", "I'll pay", "I'd pay", or "offer". Digits or words ("twenty-five",
// "thirty two", "17.50", "seventeen fifty"). A bare number is dollars: 25 -> 2500 cents.
// Decision recorded here: a caller's echo in question form ("25 each?") still counts; the
// caller said it.
// Controls that must NOT count: quantities, dates, times, phone numbers, addresses, and a
// trigger word that is not right before the number ("Can you do Tuesday at 3?").
// A recognised bare figure is caller-stated only, never tool-backed.
import { describe, expect, test } from "vitest";
import { FactLedger } from "../../../src/domain/safety/index.js";

function callerLedger(said: string): FactLedger {
	const l = new FactLedger();
	l.addFromCallerText(said);
	return l;
}

describe("R11 (a): bare caller figures in a price context are caller-stated", () => {
	test.each([
		// followed by "each"
		["twenty-five each", 2500],
		["Twenty five each.", 2500],
		["thirty two each", 3200],
		["17.50 each", 1750],
		["seventeen fifty each", 1750],
		["I'd do forty-eight each for the lot.", 4800],
		["25 each", 2500],
		// followed by "per <unit>"
		["4.25 per foot", 425],
		["twelve per board", 1200],
		["3.10 per square foot", 310],
		// followed by "apiece"
		["twenty apiece", 2000],
		["19.99 apiece", 1999],
		// followed by "a board / a piece / a unit"
		["22 a board", 2200],
		["sixteen fifty a piece", 1650],
		["thirty a unit", 3000],
		// preceded by a haggling phrase
		["How about 25?", 2500],
		["how about twenty-five", 2500],
		["Would you take 30?", 3000],
		["would you take thirty two", 3200],
		["Can you do 28?", 2800],
		["can you do seventeen fifty", 1750],
		["I'll pay 20.", 2000],
		["I'd pay twenty-two", 2200],
		["I offer 21.", 2100],
		["I'd offer nineteen.", 1900],
		["My offer is twenty-two.", 2200],
		// followed by "then"
		["Thirty-two then.", 3200],
		["Okay, 32 then.", 3200],
		["Fine, seventeen fifty then.", 1750],
	])("%s -> %i cents (caller class)", (said, cents) => {
		const l = callerLedger(said);
		expect(l.hasCallerCents(cents), said).toBe(true);
		// Caller-stated, never tool-backed.
		expect(l.hasCents(cents), said).toBe(false);
	});

	test.each([
		["25 each?", 2500],
		["Twenty-five each? Really?", 2500],
		["So thirty two then?", 3200],
	])(
		"an echo in question form still counts (the caller said it): %s",
		(said, cents) => {
			expect(callerLedger(said).hasCallerCents(cents), said).toBe(true);
		},
	);

	test("a quantity and a price in one line: only the price counts", () => {
		const l = callerLedger("I need 100 boards, how about 25 each?");
		expect(l.hasCallerCents(2500)).toBe(true);
		expect(l.hasCallerCents(10_000)).toBe(false);
		expect(l.hasCallerCents(100)).toBe(false);
	});

	test("a hundred boards at forty-eight each: the price counts, the count does not", () => {
		const l = callerLedger("A hundred boards at forty-eight each.");
		expect(l.hasCallerCents(4800)).toBe(true);
		expect(l.hasCallerCents(10_000)).toBe(false);
	});
});

describe("R11 (a) controls: numbers that are not a price do not count", () => {
	test.each([
		// quantities
		["I need 100 boards.", [100]],
		["I need a hundred boards.", [100]],
		["100 of them", [100]],
		["I'll take 25 of them.", [25]],
		["I need 10 each of the cedar and the pine boards.", [10]],
		// dates and times
		["Can you deliver on the 25th?", [25]],
		["How about the 25th?", [25]],
		["I'll pay on the 25th.", [25]],
		["Can you come at 3?", [3]],
		["How about 3 o'clock?", [3]],
		["How about 3 pm?", [3]],
		["Can you do Tuesday at 3?", [3]],
		// phone numbers
		["My number is 416 555 0147.", [416, 555, 147, 4165550147]],
		["Call me at 416-555-0147.", [416, 555, 147, 4165550147]],
		// addresses
		["I'm at 25 Main Street.", [25]],
		["Deliver to 123 Elm Road, unit 4.", [123, 4]],
	])("%s", (said, numbers) => {
		const l = callerLedger(said);
		for (const n of numbers) {
			expect(l.hasCallerCents(n * 100), `${said}: ${n} as dollars`).toBe(false);
			expect(l.hasCallerCents(n), `${said}: ${n} as cents`).toBe(false);
		}
	});

	test("an amount with a currency word still counts as before", () => {
		expect(callerLedger("I need 100 boards at $25").hasCallerCents(2500)).toBe(
			true,
		);
		expect(
			callerLedger("I need 100 boards at $25").hasCallerCents(10_000),
		).toBe(false);
	});
});
