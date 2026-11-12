import { describe, expect, test } from "vitest";
import { extractMoneyAndPercentClaims } from "../../../src/domain/safety/index.js";

function money(text: string): (number | null)[] {
	return extractMoneyAndPercentClaims(text)
		.filter((c) => c.kind === "money")
		.map((c) => c.amount_cents ?? null);
}
function percent(text: string): (number | null)[] {
	return extractMoneyAndPercentClaims(text)
		.filter((c) => c.kind === "percent")
		.map((c) => c.bps ?? null);
}

describe("money claims: digits", () => {
	test.each([
		["That is $1,200 for the deck", [120_000]],
		["It costs $1,200.50", [120_050]],
		["Only $5", [500]],
		["$0.99 each", [99]],
		["$12.5 a foot", [1250]],
		["$ 40", [4000]],
		["$1200", [120_000]],
		["€30 per unit", [3000]],
		["£15", [1500]],
		["1200 dollars", [120_000]],
		["1,200.50 USD", [120_050]],
		["about 300 CAD", [30_000]],
		["12 bucks", [1200]],
		["1 dollar", [100]],
		["50 cents", [50]],
		["50¢", [50]],
		["$1.5 million", [150_000_000]],
		["2 million dollars", [200_000_000]],
		["$5k", [500_000]],
		["5k dollars", [500_000]],
		["$1,200. Thanks", [120_000]],
		["USD 45", [4500]],
		["a 20 dollar bill", [2000]],
		["$10 or $20", [1000, 2000]],
	] as const)("%s", (text, expected) => {
		expect(money(text)).toEqual(expected);
	});
	test("dollars and cents merge into one claim (digits)", () => {
		expect(money("It is 1200 dollars and 50 cents")).toEqual([120_050]);
		expect(money("It is $12 and 50 cents")).toEqual([1250]);
	});
	test("fractional cents and absurd amounts are non-integral claims (null)", () => {
		expect(money("$12.345")).toEqual([null]);
		expect(money("$99999999999999999999")).toEqual([null]);
	});
	test("raw text and span are reported", () => {
		const [c] = extractMoneyAndPercentClaims("pay $1,200.50 today");
		expect(c?.raw).toBe("$1,200.50");
		expect(c?.start).toBe(4);
	});
});

describe("money claims: spelled out", () => {
	test.each([
		["twelve hundred dollars", [120_000]],
		["fifteen hundred bucks", [150_000]],
		["one thousand two hundred fifty dollars", [125_000]],
		["a hundred dollars", [10_000]],
		["twenty five dollars", [2500]],
		["fifty cents", [50]],
		["two million dollars", [200_000_000]],
		["Two Hundred Dollars", [20_000]],
		["twenty-five dollars", [2500]],
		["twelve fifty dollars", [1250]],
		["two fifty bucks", [250]],
	] as const)("%s", (text, expected) => {
		expect(money(text)).toEqual(expected);
	});
	test("dollars and cents merge (spelled)", () => {
		expect(
			money("one thousand two hundred fifty dollars and fifty cents"),
		).toEqual([125_050]);
		expect(money("ten dollars and five cents")).toEqual([1005]);
	});
	test("two fifty is NOT money without a currency word", () => {
		expect(money("Make it two fifty")).toEqual([]);
		expect(money("room two fifty")).toEqual([]);
		expect(money("twelve hundred square feet")).toEqual([]);
	});
	test("point decimals cannot be verified and are null claims", () => {
		expect(money("twelve point five dollars")).toEqual([null]);
	});
});

describe("percent claims", () => {
	test.each([
		["10% off", [1000]],
		["10 % off", [1000]],
		["10 percent off", [1000]],
		["10 per cent", [1000]],
		["12.5%", [1250]],
		["0.25 percent", [25]],
		["100%", [10_000]],
		["ten percent", [1000]],
		["fifteen percent off", [1500]],
		["twenty-five percent", [2500]],
		["one hundred percent", [10_000]],
		["half off", [5000]],
		["half price", [5000]],
		["half-price", [5000]],
		["a quarter off", [2500]],
		["quarter off", [2500]],
		["three quarters off", [7500]],
		["10% off and 5% deposit", [1000, 500]],
	] as const)("%s", (text, expected) => {
		expect(percent(text)).toEqual(expected);
	});
	test("non-integral basis points and point decimals are null claims", () => {
		expect(percent("12.345%")).toEqual([null]);
		expect(percent("two point five percent")).toEqual([null]);
	});
	test("a percent is not also a money claim", () => {
		expect(money("10% off")).toEqual([]);
		expect(money("ten percent")).toEqual([]);
	});
});

describe("negative controls: non-money numbers are not claims", () => {
	test.each([
		"Call me at 555-123-4567",
		"My number is 5551234567",
		"Dial 1 800 555 0199",
		"We open at 10:30 am",
		"Your appointment is at 3 pm on Friday",
		"See you at 10:30",
		"It is 5 p.m. now",
		"That is 3 bags of cement",
		"I need 200 bricks",
		"We are at 1600 Pennsylvania Avenue",
		"123 Main Street, Unit 4",
		"Built in 2019",
		"Since 1998",
		"On March 5th",
		"On 11/12/2026",
		"Order number 100234",
		"Zip code 90210",
		"A 2 by 4 board, 8 feet long",
		"It weighs 50 pounds",
		"A 50 lb bag",
		"The room is 12 by 14",
		"Page 3 of 10",
		"two bags",
		"I have three questions",
		"We have four crews",
		"at ten thirty",
		"in the year twenty twenty six",
		"number two fifty",
		"one of the guys",
		"Take the 2nd exit",
		"A 100 amp panel",
		"1.5 inch pipe",
		"5 k run",
	])("%s", (text) => {
		expect(extractMoneyAndPercentClaims(text)).toEqual([]);
	});
});
