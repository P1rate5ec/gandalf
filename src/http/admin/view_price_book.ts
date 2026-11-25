import { TAX_CLASSES } from "../../domain/office/vocabulary.js";
import type { PriceBookItem } from "../../services/office/price_book.js";
import {
	block,
	col,
	flags,
	label,
	links,
	note,
	pagehead,
	pill,
	said,
	stack,
	table,
} from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";
import {
	officeButton,
	officeForm,
	officeTextForm,
} from "./view_office_common.js";

export function priceBookPage(
	items: readonly PriceBookItem[],
	fmt: Formatter,
): SafeHtml {
	const rows = items.map((item) => ({
		cells: [
			stack(item.code, flags(item)),
			said(item.description),
			said(item.unit),
			fmt.money(item.cost_minor, item.currency),
			fmt.money(item.price_minor, item.currency),
			label(item.tax_class),
			item.is_active ? pill("In use", "mint") : pill("Out of use", "neutral"),
			fmt.time(item.updated_at),
			officeButton(
				"price-book-use",
				item.is_active ? "Take out of use" : "Put back",
				{ code: item.code, in_use: item.is_active ? "no" : "yes" },
			),
		],
	}));
	return page({
		title: "Price book",
		active: "/price-book",
		fmt,
		body: html`${pagehead({
			title: "Price book",
			lede: "What you charge. Estimates take prices from here or from your own words; nothing else.",
		})}
${items.length === 0 ? note("It is empty until you import a file or enter an item. No price is ever made up.", "neutral") : ""}
${table(
	"Items",
	[
		col("Code", "code"),
		col("Description", "text"),
		col("Unit", "label"),
		col("Cost", "num"),
		col("Price", "num"),
		col("Tax", "label"),
		col("State", "status"),
		col("Changed", "time"),
		col("Action", "label"),
	],
	rows,
	"No items. Import a file or enter one.",
)}
${block(
	"Add or change one item",
	officeForm("price-book-save", "Save", [
		["code", "code"],
		["description", "description"],
		["unit", "unit, such as hour or sqft"],
		["cost", "cost, or empty"],
		["price", "price, such as 85.00"],
		["tax_class", "tax", "standard", TAX_CLASSES],
	]),
	"The code decides: an existing code is replaced.",
)}
${block("Import a file", links(["/price-book/import", "Import a CSV file"]))}`,
	});
}

export function priceBookImportPage(fmt: Formatter): SafeHtml {
	return page({
		title: "Import a price book",
		active: "/price-book",
		detail: true,
		fmt,
		body: html`${pagehead({
			title: "Import a price book",
			lede: "Paste the file. The first line names the columns, as the empty box shows them. One bad row and nothing is stored; every bad row is named.",
		})}
${officeTextForm("price-book-import", "Import", {
	name: "csv",
	hint: "the file, with its header line",
	example: "code,description,unit,cost,price,currency,tax_class",
})}`,
	});
}
