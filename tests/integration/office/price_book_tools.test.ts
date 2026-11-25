import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
	importPriceBookCsv,
	listPriceBook,
} from "../../../src/services/office/price_book.js";
import { toolBench } from "../owner/tool_bench.js";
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
	const task = await taskSaying(deps, "import prices.csv; One is $2 each");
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

/* Review H3. */
const HEAD = "code,description,unit,cost,price,currency,tax_class\n";
async function importing(csv: string, said: string) {
	const files = { "p.csv": HEAD + csv };
	const bench = await toolBench(
		deps,
		{ workspace: { read: async () => files["p.csv"] } as never },
		said,
	);
	const checked = await bench.run("price_book_check_file", { path: "p.csv" });
	const { unchanged: _same, ...seen } = (checked.data ?? {}) as Record<
		string,
		unknown
	>;
	return { bench, files, args: { path: "p.csv", ...seen } };
}

test("the model's own file sets no price, cost or exemption the owner did not say", async () => {
	for (const [csv, said] of [
		["A,One,each,,2,CAD,standard\n", "import p.csv, I have put it there"],
		["A,One,each,1,2,CAD,standard\n", "One is $2 each"],
		["A,One,each,,2,CAD,exempt\n", "One is $2 each"],
		["A,One,each,,2,CAD,standard\nB,Two,each,,3,CAD,standard\n", "One is $2"],
	] as const) {
		const { bench, args } = await importing(csv, said);
		expect(await bench.run("price_book_import_file", args), csv).toMatchObject({
			status: "refused",
			code: "not_allowed",
		});
		expect(bench.asked(), csv).toBeNull();
	}
	expect(await listPriceBook(deps)).toEqual([]);
});

test("what the owner approves names every price, and what it replaces", async () => {
	const owners = await importPriceBookCsv(deps, {
		csv: `${HEAD}A,One,each,,2,CAD,standard\n`,
	});
	expect(owners.ok).toBe(true);
	const { bench, args } = await importing(
		"A,One,each,,2.50,CAD,standard\nB,Two,box,4,9,CAD,exempt\n",
		"One goes to $2.50, Two is $9 a box and costs me $4, and Two is tax exempt",
	);
	expect(await bench.run("price_book_import_file", args)).toMatchObject({
		status: "ok",
	});
	expect(bench.asked()).toMatchObject({
		added: 1,
		changed: 1,
		changes: [
			"A, One: $2.50 CAD per each, cost not known, taxed (now $2.00 CAD per each, cost not known, taxed)",
			"new: B, Two: $9.00 CAD per box, cost $4.00 CAD, tax exempt",
		],
	});
	expect((await listPriceBook(deps)).map((i) => i.price_minor)).toEqual([
		250, 900,
	]);
});

test("the file or the book changed after the yes: refused, nothing stored", async () => {
	const one = await importing("A,One,each,,2,CAD,standard\n", "One is $2");
	expect(one.args).toMatchObject({
		sha256: createHash("sha256").update(one.files["p.csv"]).digest("hex"),
	});
	expect(
		await one.bench.run("price_book_import_file", one.args, async () => {
			one.files["p.csv"] = `${HEAD}A,One,each,,2,CAD,exempt\n`;
		}),
	).toMatchObject({ status: "refused" });
	expect(await listPriceBook(deps)).toEqual([]);
	await importPriceBookCsv(deps, {
		csv: `${HEAD}A,One,each,,5,CAD,standard\n`,
	});
	const two = await importing("A,One,each,,2,CAD,standard\n", "One is $2");
	expect(
		await two.bench.run("price_book_import_file", two.args, () =>
			importPriceBookCsv(deps, {
				csv: `${HEAD}A,One,each,,6,CAD,standard\n`,
			}),
		),
	).toMatchObject({ status: "refused", code: "changed" });
	expect(await listPriceBook(deps)).toMatchObject([{ price_minor: 600 }]);
});
