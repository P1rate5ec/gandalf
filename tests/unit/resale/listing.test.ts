import { expect, test } from "vitest";
import {
	checkListingText,
	composeListing,
	type ListingFacts,
} from "../../../src/domain/resale/listing.js";

const facts: ListingFacts = {
	title: "Oak chair",
	category: "furniture",
	condition: "No missing parts. One scratch on the seat",
	measurements: "45 cm wide, 90.5 cm high",
	price_minor: 12000,
	currency: "CAD",
	quantity: 2,
};
const rules = { title_max: 60, body_max: 400 };
const check = (body: string, f = facts) =>
	checkListingText({ title: "Oak chair", body }, f, rules);

test("the composed text states the record and nothing else, and passes its own check", () => {
	const text = composeListing(facts);
	expect(text).toEqual({
		title: "Oak chair",
		body: [
			"Oak chair",
			"Condition: No missing parts. One scratch on the seat",
			"Size: 45 cm wide, 90.5 cm high",
			"Quantity: 2",
			"Price: $120.00 CAD each",
		].join("\n"),
	});
	expect(checkListingText(text, facts, rules)).toEqual([]);
	const bare = {
		...facts,
		condition: null,
		measurements: null,
		price_minor: null,
		currency: null,
		quantity: 1,
	};
	expect(composeListing(bare)).toEqual({
		title: "Oak chair",
		body: "Oak chair",
	});
});

test("a price that is not the record's is refused, in any spelling", () => {
	for (const body of [
		"Oak chair, $100",
		"Oak chair, 100 CAD",
		"Oak chair for one hundred dollars",
		"Oak chair $45",
		"Oak chair $120, was $200",
		"Oak chair 120.50",
		"Oak chair, 10% off",
		"Oak chair €120",
		"Oak chair １００",
		"Oak chair $120 or 45",
	])
		expect(check(body), body).not.toEqual([]);
	for (const body of [
		"Oak chair, $120",
		"Oak chair, $120.00 CAD",
		"Price: 120.00 CAD",
	])
		expect(check(body), body).toEqual([]);
	expect(check("Oak chair, $120", { ...facts, price_minor: null })).not.toEqual(
		[],
	);
});

test("a size that is not the record's is refused: another number, another unit", () => {
	for (const body of [
		"Oak chair 46 cm wide",
		"Oak chair 45 inches wide",
		"Oak chair 90 cm high",
		"Oak chair 45 m wide",
		"Size: 120",
		"Size: 2",
		"Quantity: 45",
		"Size 120 wide",
	])
		expect(check(body), body).not.toEqual([]);
	expect(check("Oak chair, 45 cm wide")).toEqual([]);
	expect(check("Oak chair, 45cm wide")).toEqual([]);
});

test("a claim that is not in the record is refused, also one made by rearranging its words", () => {
	for (const body of [
		"Solid oak chair",
		"Oak chair, vintage",
		"Oak chair, like new",
		"Oak chair with warranty",
		"Oak chair, no scratch",
		"Oak chair, scratch no",
		"Oak chair, no parts",
		"Oak chair, free delivery",
		"Call 416 555 0101",
		"Oak chair https://example.test",
		"Oak chair me@example.test",
		"Oak chair, оak",
	])
		expect(check(body), body).not.toEqual([]);
	for (const body of [
		"For sale: oak chair",
		"Oak chair. Condition: one scratch on the seat.",
		"This oak chair has no missing parts",
	])
		expect(check(body), body).toEqual([]);
});

test("the channel's lengths are kept", () => {
	expect(
		checkListingText({ title: "Oak chair", body: "Oak chair" }, facts, {
			title_max: 5,
			body_max: 4,
		}).sort(),
	).toEqual(["body_too_long", "title_too_long"]);
	expect(
		checkListingText({ title: " ", body: "" }, facts, rules).sort(),
	).toEqual(["body_empty", "title_empty"]);
});
