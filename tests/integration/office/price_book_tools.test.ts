import { afterEach, beforeEach, expect, test } from "vitest";
import { listPriceBook } from "../../../src/services/office/price_book.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { CONFIG, callTool, gateOf, taskSaying } from "./support.js";

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps(CONFIG);
});
afterEach(async () => {
	await deps.close();
});

const ITEM = {
	code: "LAB",
	description: "Labour",
	unit: "hour",
	price: "85",
	cost: "",
	tax_class: "standard",
	owner_words: "labour is 85 an hour",
};

test("a price the owner said is stored; every change waits for their yes", async () => {
	const task = await taskSaying(
		deps,
		"Add labour to the price book: labour is 85 an hour.",
	);
	expect(gateOf("price_book_set_item", ITEM)).toBe("approve");
	expect(gateOf("price_book_search", { query: "" })).toBe("run");
	expect(
		gateOf("price_book_import_file", {
			path: "p.csv",
			sha256: "a".repeat(64),
			added: 1,
			changed: 0,
		}),
	).toBe("approve");
	expect(await callTool(deps, task, "price_book_set_item", ITEM)).toMatchObject(
		{ status: "ok", data: { created: true } },
	);
	expect(await listPriceBook(deps)).toMatchObject([
		{ code: "LAB", price_minor: 8500 },
	]);
	const found = await callTool(deps, task, "price_book_search", {
		query: "labour",
	});
	expect(found.data).toMatchObject({ items: [{ code: "LAB" }] });
	expect(JSON.stringify(found.data)).not.toContain("Labour");
});

test("a price the model made up, or words the owner never said, store nothing", async () => {
	const task = await taskSaying(deps, "Add labour to the price book.");
	for (const over of [{}, { owner_words: "Add labour to the price book" }])
		expect(
			await callTool(deps, task, "price_book_set_item", { ...ITEM, ...over }),
		).toMatchObject({ status: "refused", code: "not_allowed" });
	const other = await taskSaying(deps, "labour is 85 an hour");
	expect(
		await callTool(deps, other, "price_book_set_item", {
			...ITEM,
			price: "86",
		}),
	).toMatchObject({ status: "refused" });
	/* Another conversation's words do not count here. */
	expect(await callTool(deps, task, "price_book_set_item", ITEM)).toMatchObject(
		{ status: "refused" },
	);
	expect(await listPriceBook(deps)).toEqual([]);
});

/* Review M4. */
test("an item's tax class is the owner's: standard unless they say otherwise, kept as it was", async () => {
	const task = await taskSaying(
		deps,
		"labour is 85 an hour, permits are 60 and tax exempt. Now permits are 65. Make permits taxable at 65.",
	);
	const save = (over: Partial<typeof ITEM>) =>
		callTool(deps, task, "price_book_set_item", { ...ITEM, ...over });
	const permit = { code: "PERMIT", description: "Permit", unit: "each" };
	expect(await save({ tax_class: "exempt" })).toMatchObject({
		status: "refused",
		code: "not_allowed",
	});
	expect(
		await save({
			...permit,
			price: "60",
			tax_class: "exempt",
			owner_words: "permits are 60 and tax exempt",
		}),
	).toMatchObject({ status: "ok" });
	const now = { ...permit, price: "65", owner_words: "Now permits are 65" };
	expect(await save({ ...now, tax_class: "standard" })).toMatchObject({
		status: "refused",
		code: "not_allowed",
	});
	expect(await save({ ...now, tax_class: "exempt" })).toMatchObject({
		status: "ok",
	});
	expect(
		await save({
			...permit,
			price: "65",
			tax_class: "standard",
			owner_words: "Make permits taxable at 65",
		}),
	).toMatchObject({ status: "ok" });
});

test("a file is checked, then imported only as it was checked", async () => {
	const task = await taskSaying(deps, "import prices.csv");
	const files: Record<string, string> = {
		"prices.csv":
			"code,description,unit,cost,price,currency,tax_class\nA,One,each,,2,CAD,standard\n",
		"bad.csv":
			"code,description,unit,cost,price,currency,tax_class\nA,One,each,,two,CAD,standard\n",
	};
	const workspace = {
		read: async (path: string) => files[path] ?? "",
	} as never;
	const bad = await callTool(
		deps,
		task,
		"price_book_check_file",
		{ path: "bad.csv" },
		{ workspace },
	);
	expect(bad).toMatchObject({ status: "refused" });
	expect(JSON.stringify(bad.data)).toContain("line 2");
	const checked = await callTool(
		deps,
		task,
		"price_book_check_file",
		{ path: "prices.csv" },
		{ workspace },
	);
	expect(checked).toMatchObject({ data: { added: 1, changed: 0 } });
	const args = {
		path: "prices.csv",
		sha256: checked.data?.sha256,
		added: 1,
		changed: 0,
	};
	expect(
		await callTool(
			deps,
			task,
			"price_book_import_file",
			{ ...args, added: 2 },
			{ workspace },
		),
	).toMatchObject({ status: "refused", code: "not_allowed" });
	const before = files["prices.csv"] ?? "";
	files["prices.csv"] = before.replace(",2,", ",3,");
	expect(
		await callTool(deps, task, "price_book_import_file", args, { workspace }),
	).toMatchObject({ status: "refused", code: "file_changed" });
	files["prices.csv"] = before;
	expect(await listPriceBook(deps)).toEqual([]);
	expect(
		await callTool(deps, task, "price_book_import_file", args, { workspace }),
	).toMatchObject({ status: "ok" });
	expect(await listPriceBook(deps)).toHaveLength(1);
	expect(
		await callTool(deps, task, "price_book_check_file", { path: "prices.csv" }),
	).toMatchObject({ status: "refused", code: "not_available" });
});
