import { expect, test } from "vitest";
import { FactLedger } from "../../../src/domain/safety/fact_ledger.js";
import { ownerLineProblem } from "../../../src/domain/safety/owner_line.js";

/* D-165: the checks a line the owner sends into a live call passes on both sides. */

const empty = () => new FactLedger();

test("plain words pass; blank, long, invisible, card and figure do not", () => {
	expect(ownerLineProblem("Bobby will call you in ten minutes.", empty())).toBe(
		undefined,
	);
	expect(ownerLineProblem("   ", empty())).toBe("empty");
	expect(ownerLineProblem("a".repeat(301), empty())).toBe("too_long");
	expect(ownerLineProblem("Hi\u200b there", empty())).toBe("bad_characters");
	expect(ownerLineProblem("Line one\nline two", empty())).toBe(
		"bad_characters",
	);
	expect(ownerLineProblem("Card 4111 1111 1111 1111 please", empty())).toBe(
		"holds_card",
	);
	expect(ownerLineProblem("It is $4,500 for the deck.", empty())).toBe(
		"unconfirmed_figure",
	);
	expect(ownerLineProblem("We can do 20 percent off.", empty())).toBe(
		"unconfirmed_figure",
	);
});
