import { describe, expect, test } from "vitest";
import { parsePriceBookCsv } from "../../../src/domain/office/price_book_csv.js";

const HEAD = "code,description,unit,cost,price,currency,tax_class";
const read = (...rows: string[]) =>
	parsePriceBookCsv([HEAD, ...rows].join("\n"), "CAD");

describe("the owner's price book file", () => {
	test("rows become items; an empty cost is not known, never zero", () => {
		expect(
			read(
				'DECK-1,"Cedar decking, ""clear""",sqft,4.10,12.50,CAD,standard',
				"PERMIT,Permit handling,each,,150,CAD,exempt",
			),
		).toEqual({
			ok: true,
			value: [
				{
					code: "DECK-1",
					description: 'Cedar decking, "clear"',
					unit: "sqft",
					cost_minor: 410,
					price_minor: 1250,
					currency: "CAD",
					tax_class: "standard",
				},
				{
					code: "PERMIT",
					description: "Permit handling",
					unit: "each",
					cost_minor: null,
					price_minor: 15_000,
					currency: "CAD",
					tax_class: "exempt",
				},
			],
		});
	});

	test("a byte order mark, CRLF, blank lines and columns in another order are read", () => {
		const csv =
			"\uFEFFprice,code,unit,description,tax_class,currency,cost\r\n10,A,each,One,standard,cad,\r\n\r\n";
		expect(parsePriceBookCsv(csv, "CAD")).toMatchObject({
			ok: true,
			value: [{ code: "A", price_minor: 1000, currency: "CAD" }],
		});
	});

	test("every bad row is named with its line and what is wrong; nothing comes back", () => {
		const result = read(
			"A,One,each,,10,CAD,standard",
			",No code,each,,10,CAD,standard",
			"B,Two,each,,ten,CAD,standard",
			"C,Three,each,,10,USD,standard",
			"D,Four,each,-1,10,CAD,vat",
			"A,Again,each,,11,CAD,standard",
			"E,Five,each,,10,CAD",
		);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.error.map((e) => e.line)).toEqual([3, 4, 5, 6, 7, 8]);
		const said = (line: number) =>
			result.error.find((e) => e.line === line)?.problem ?? "";
		expect(said(3)).toContain("code");
		expect(said(4)).toContain("price");
		expect(said(5)).toContain("CAD");
		expect(said(6)).toContain("cost");
		expect(said(6)).toContain("tax_class");
		expect(said(7)).toContain("line 2");
		expect(said(8)).toContain("7 columns");
	});

	test("a line number counts file lines, also after a quoted field with a line break", () => {
		const result = read(
			'A,"One\ntwo",each,,10,CAD,standard',
			"B,Bad,each,,x,CAD,standard",
		);
		expect(result.ok ? [] : result.error.map((e) => e.line)).toEqual([2, 4]);
	});

	test.each([
		["", "empty"],
		[HEAD, "no rows"],
		["code,description\nA,One", "missing"],
		[`${HEAD},extra\nA,One,each,,1,CAD,standard,x`, "extra"],
		[`${HEAD}\nA,"One,each,,1,CAD,standard`, "quote"],
	])("a file that is not a price book is refused: %j", (csv, word) => {
		const result = parsePriceBookCsv(csv, "CAD");
		expect(result.ok).toBe(false);
		if (!result.ok)
			expect(JSON.stringify(result.error).toLowerCase()).toContain(word);
	});

	test("more rows than the limit are refused", () => {
		const rows = Array.from(
			{ length: 5001 },
			(_, i) => `C${i},Item,each,,1,CAD,standard`,
		);
		expect(read(...rows).ok).toBe(false);
	});
});
