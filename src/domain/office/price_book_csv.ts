import { parseDecimalMoney } from "../pricing/estimate.js";
import { err, ok, type Result } from "../shared/result.js";
import { TAX_CLASSES, type TaxClass } from "./vocabulary.js";

/**
 * The owner's price book file. Pure: the whole file is read, every bad row is named, and one
 * bad row means no items at all (nothing partial). RFC 4180 quoting.
 */

export const PRICE_BOOK_COLUMNS = [
	"code",
	"description",
	"unit",
	"cost",
	"price",
	"currency",
	"tax_class",
] as const;
type Column = (typeof PRICE_BOOK_COLUMNS)[number];
export const MAX_PRICE_BOOK_ROWS = 5000;
export const MAX_PRICE_BOOK_CHARACTERS = 1_000_000;

export interface PriceBookRow {
	readonly code: string;
	readonly description: string;
	readonly unit: string;
	/** null: the owner did not say. Never zero for "unknown". */
	readonly cost_minor: number | null;
	readonly price_minor: number;
	readonly currency: string;
	readonly tax_class: TaxClass;
}

export interface CsvProblem {
	/** The line of the file the row starts on, from 1. */
	readonly line: number;
	readonly problem: string;
}

interface Record_ {
	readonly line: number;
	readonly fields: readonly string[];
}

function records(text: string): Result<Record_[], CsvProblem[]> {
	const out: Record_[] = [];
	let fields: string[] = [];
	let field = "";
	let quoted = false;
	let wasQuoted = false;
	let line = 1;
	let started = 1;
	const endField = () => {
		fields.push(wasQuoted ? field : field.trim());
		field = "";
		wasQuoted = false;
	};
	const endRecord = () => {
		endField();
		if (fields.length > 1 || fields[0] !== "")
			out.push({ line: started, fields });
		fields = [];
	};
	for (let i = 0; i < text.length; i++) {
		const c = text[i] as string;
		if (quoted) {
			if (c === '"' && text[i + 1] === '"') {
				field += '"';
				i++;
			} else if (c === '"') quoted = false;
			else {
				if (c === "\n") line++;
				field += c;
			}
		} else if (c === '"') {
			if (field.trim() !== "" || wasQuoted)
				return err([
					{ line: started, problem: "a quote in the middle of a field" },
				]);
			field = "";
			quoted = true;
			wasQuoted = true;
		} else if (c === ",") endField();
		else if (c === "\n") {
			line++;
			endRecord();
			started = line;
		} else if (c !== "\r" && !(wasQuoted && c.trim() === "")) {
			if (wasQuoted)
				return err([{ line: started, problem: "text after a closing quote" }]);
			field += c;
		}
	}
	if (quoted)
		return err([{ line: started, problem: "a quote that is never closed" }]);
	endRecord();
	return ok(out);
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it finds
const CONTROL = /[\u0000-\u001f\u007f]/;

/** What is wrong with a plain text field, or undefined. */
export function textProblem(
	name: string,
	value: string,
	max: number,
): string | undefined {
	if (value.trim() === "") return `${name} is empty`;
	if (value.length > max) return `${name} is longer than ${max} characters`;
	return CONTROL.test(value) ? `${name} has a control character` : undefined;
}

/** The checks one item has to pass, whether it came from a file or from the owner. */
export function readItem(
	raw: Readonly<Record<Column, string>>,
	currency: string,
): Result<PriceBookRow, string[]> {
	const problems = [
		textProblem("code", raw.code, 40),
		textProblem("description", raw.description, 200),
		textProblem("unit", raw.unit, 20),
	].filter((p) => p !== undefined);
	const price = parseDecimalMoney(raw.price);
	if (!price.ok) problems.push("price is not a plain amount such as 12.50");
	const cost = raw.cost === "" ? ok(null) : parseDecimalMoney(raw.cost);
	if (!cost.ok) problems.push("cost is not a plain amount such as 12.50");
	if (raw.currency.toUpperCase() !== currency)
		problems.push(`currency is not ${currency}, the business's own`);
	const taxClass = TAX_CLASSES.find((c) => c === raw.tax_class.toLowerCase());
	if (taxClass === undefined)
		problems.push(`tax_class is not one of ${TAX_CLASSES.join(", ")}`);
	if (!price.ok || !cost.ok || taxClass === undefined || problems.length > 0)
		return err(problems);
	return ok({
		code: raw.code.trim(),
		description: raw.description.trim(),
		unit: raw.unit.trim(),
		cost_minor: cost.value,
		price_minor: price.value,
		currency,
		tax_class: taxClass,
	});
}

export function parsePriceBookCsv(
	csv: string,
	currency: string,
): Result<PriceBookRow[], CsvProblem[]> {
	const whole = (problem: string) => err([{ line: 1, problem }]);
	if (csv.length > MAX_PRICE_BOOK_CHARACTERS)
		return whole("the file is too large");
	const read = records(csv.replace(/^\uFEFF/, ""));
	if (!read.ok) return read;
	const [header, ...rows] = read.value;
	if (header === undefined) return whole("the file is empty");
	const names = header.fields.map((f) => f.trim().toLowerCase());
	const missing = PRICE_BOOK_COLUMNS.filter((c) => !names.includes(c));
	if (missing.length > 0)
		return whole(`missing columns: ${missing.join(", ")}`);
	const extra = names.filter(
		(n, i) =>
			!(PRICE_BOOK_COLUMNS as readonly string[]).includes(n) ||
			names.indexOf(n) !== i,
	);
	if (extra.length > 0)
		return whole("extra columns: only the named ones are read");
	if (rows.length === 0) return whole("there are no rows below the header");
	if (rows.length > MAX_PRICE_BOOK_ROWS)
		return whole(`more than ${MAX_PRICE_BOOK_ROWS} rows`);
	const problems: CsvProblem[] = [];
	const items: PriceBookRow[] = [];
	const seen = new Map<string, number>();
	for (const row of rows) {
		if (row.fields.length !== names.length) {
			problems.push({
				line: row.line,
				problem: `it needs ${names.length} columns and has ${row.fields.length}`,
			});
			continue;
		}
		const at = (c: Column) => row.fields[names.indexOf(c)] ?? "";
		const item = readItem(
			{
				code: at("code"),
				description: at("description"),
				unit: at("unit"),
				cost: at("cost"),
				price: at("price"),
				currency: at("currency"),
				tax_class: at("tax_class"),
			},
			currency,
		);
		const key = at("code").trim().toLowerCase();
		const earlier = key === "" ? undefined : seen.get(key);
		const wrong = item.ok ? [] : [...item.error];
		if (earlier !== undefined)
			wrong.push(`the same code is on line ${earlier}`);
		else if (key !== "") seen.set(key, row.line);
		if (wrong.length > 0)
			problems.push({ line: row.line, problem: wrong.join("; ") });
		else if (item.ok) items.push(item.value);
	}
	return problems.length > 0 ? err(problems) : ok(items);
}
