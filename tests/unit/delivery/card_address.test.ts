import { describe, expect, test } from "vitest";
import {
	cardlessPair,
	holdsCardNumber,
	mayBeCardAddress,
	mayHoldCard,
	NOT_SHOWN,
	shownAddress,
	withoutCardNumbers,
} from "../../../src/domain/delivery/card_address.js";
import { CARD_REDACTION_MARK } from "../../../src/domain/safety/index.js";

/*
 * m-1 (ported from lane/k1-int): what the owner is shown of a message that waits for a yes.
 * Every number and address is made up; the cards are the networks' published test numbers.
 */

const CARD_ADDRESSES = [
	["16 digits", "4111111111111111"],
	// redactCardNumbers alone misses this one: one run of 17 digits that fails Luhn whole.
	["after a 1, no spaces", "+14111111111111111"],
	["after a country code", "+4915735797008"],
	["spaced", "+1 4111 1111 1111 1111"],
	["13 digits", "+4222222222222"],
	["joined with an extension", "+1 416 555 0100 ext 4111111111111111"],
] as const;
const ORDINARY = [
	"+14165550100",
	"+1 (416) 555-0100",
	"ada@example.test",
	"bob2024@example.test",
] as const;

describe("mayBeCardAddress and shownAddress (D-116's rule)", () => {
	test.each(CARD_ADDRESSES)("%s may be a card number", (_, address) => {
		expect(mayBeCardAddress(address)).toBe(true);
		expect(shownAddress(address)).toBe(NOT_SHOWN);
	});
	test.each(ORDINARY)("%s is shown as it is", (address) => {
		expect(mayBeCardAddress(address)).toBe(false);
		expect(shownAddress(address)).toBe(address);
	});
	test("no address is no card", () => {
		expect(mayBeCardAddress(null)).toBe(false);
		expect(shownAddress(null)).toBeNull();
	});
});

describe("words and names", () => {
	test("a card number in the words is the mark; words without one are as they are", () => {
		expect(withoutCardNumbers("Pay with 4111 1111 1111 1111 today")).toBe(
			`Pay with ${CARD_REDACTION_MARK} today`,
		);
		expect(withoutCardNumbers("See you Tuesday at 10.")).toBe(
			"See you Tuesday at 10.",
		);
		expect(withoutCardNumbers(null)).toBeNull();
	});
	test("a card split between the name and the words is found and shown as two marks", () => {
		const name = "Ada 4111 1111";
		const words = "1111 1111 please";
		expect(holdsCardNumber(name, words)).toBe(true);
		const shown = cardlessPair(name, words);
		expect(shown.name).not.toMatch(/1111/);
		expect(shown.words).not.toMatch(/1111/);
		expect(shown.words).toContain(CARD_REDACTION_MARK);
	});
	test("mayHoldCard: any of the address, the name or the words", () => {
		const plain = {
			address: "+14165550100",
			name: "Ada Owner",
			words: "About the deck boards.",
		};
		expect(mayHoldCard(plain)).toBe(false);
		expect(mayHoldCard({ ...plain, address: "+14111111111111111" })).toBe(true);
		expect(mayHoldCard({ ...plain, name: "Ada 4111111111111111" })).toBe(true);
		expect(mayHoldCard({ ...plain, words: "card 4111 1111 1111 1111" })).toBe(
			true,
		);
		expect(mayHoldCard({ address: null, name: null, words: null })).toBe(false);
	});
});
