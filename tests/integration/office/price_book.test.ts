import { afterEach, beforeEach, expect, test } from "vitest";
import {
	checkPriceBookCsv,
	importPriceBookCsv,
	listPriceBook,
	savePriceBookItem,
	searchPriceBook,
	setPriceBookItemActive,
} from "../../../src/services/office/price_book.js";
import { must } from "../follow_ups/support.js";
import {
	auditRows,
	createTestDeps,
	type TestDeps,
} from "../services/support.js";

const HEAD = "code,description,unit,cost,price,currency,tax_class\n";
let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps({ locale: { currency: "CAD" } });
});
afterEach(async () => {
	await deps.close();
});

test("it starts empty", async () => {
	expect(await listPriceBook(deps)).toEqual([]);
});

test("an import adds and changes rows, leaves others alone, and is audited by counts", async () => {
	expect(
		await must(
			importPriceBookCsv(deps, {
				csv: `${HEAD}A,One,each,1.00,2.00,CAD,standard\nB,Two,hour,,90,CAD,standard\n`,
			}),
		),
	).toEqual({ added: 2, changed: 0, unchanged: 0 });
	expect(
		await must(
			importPriceBookCsv(deps, {
				csv: `${HEAD}B,Two,hour,,95,CAD,standard\nC,Three,each,,1,CAD,exempt\n`,
			}),
		),
	).toEqual({ added: 1, changed: 1, unchanged: 0 });
	expect(
		(await listPriceBook(deps)).map((i) => [
			i.code,
			i.price_minor,
			i.cost_minor,
		]),
	).toEqual([
		["A", 200, 100],
		["B", 9500, null],
		["C", 100, null],
	]);
	const audits = await auditRows(deps.db, "price_book_imported");
	expect(audits.map((a) => a.data)).toEqual([
		{ added: 2, changed: 0, unchanged: 0 },
		{ added: 1, changed: 1, unchanged: 0 },
	]);
});

test("one bad row and nothing is stored; the row is named", async () => {
	const result = await importPriceBookCsv(deps, {
		csv: `${HEAD}A,One,each,,2,CAD,standard\nB,Two,each,,x,CAD,standard\n`,
	});
	expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
	if (!result.ok) expect(result.error.message).toContain("line 3");
	expect(await listPriceBook(deps)).toEqual([]);
});

test("a check says what an import would do and stores nothing", async () => {
	await must(
		importPriceBookCsv(deps, { csv: `${HEAD}A,One,each,,2,CAD,standard\n` }),
	);
	expect(
		await must(
			checkPriceBookCsv(deps, {
				csv: `${HEAD}A,One,each,,3,CAD,standard\nB,Two,each,,1,CAD,standard\n`,
			}),
		),
	).toEqual({ added: 1, changed: 1, unchanged: 0 });
	expect(await listPriceBook(deps)).toHaveLength(1);
});

test("with no business currency configured nothing can be priced", async () => {
	const bare = await createTestDeps({});
	try {
		expect(
			await importPriceBookCsv(bare, {
				csv: `${HEAD}A,One,each,,2,CAD,standard\n`,
			}),
		).toMatchObject({ ok: false, error: { code: "not_allowed" } });
	} finally {
		await bare.close();
	}
});

test("the owner sets one item, changes it, and takes it out of use", async () => {
	const item = {
		code: "LAB",
		description: "Labour",
		unit: "hour",
		price: "85.00",
		cost: "",
		tax_class: "standard",
	};
	expect(await must(savePriceBookItem(deps, item))).toMatchObject({
		created: true,
	});
	expect(
		await must(savePriceBookItem(deps, { ...item, price: "90", cost: "40.5" })),
	).toMatchObject({ created: false });
	expect(await searchPriceBook(deps, "labo")).toMatchObject([
		{ code: "LAB", price_minor: 9000, cost_minor: 4050, currency: "CAD" },
	]);
	expect(await savePriceBookItem(deps, { ...item, price: "-1" })).toMatchObject(
		{ ok: false, error: { code: "invalid_input" } },
	);
	await must(setPriceBookItemActive(deps, { code: "LAB", active: false }));
	expect(await searchPriceBook(deps, "labour")).toEqual([]);
	expect(await listPriceBook(deps)).toHaveLength(1);
});
